import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { Activity, WorkStep } from '../../shared/m1.js';
import { safeDetail, safeProse } from '../m1/detail.js';

// Swarm 2.3.1. Keep the board document in SQLite. Only the two thread hashes
// are needed beyond the public projection, for matching local Codex activity.
const projection = `
  SELECT id, root, updated, doc->>'workspace' AS project, doc->>'owner' AS owner,
    (SELECT json_group_array(json_object(
      'name', value->>'name', 'state', value->>'state',
      'review', CASE WHEN value->>'role'='verifier' AND json_type(value,'$.summary')='text' THEN value->>'summary' END,
      'updated', value->>'updated', 'thread', value->>'thread'))
     FROM json_each(doc,'$.members') WHERE type='object' AND key<32) AS members,
    (SELECT json_group_array(json_object(
      'id', value->>'id', 'assignee', value->>'assignee',
      'brief', CASE WHEN json_type(value,'$.brief')='text' THEN value->>'brief' END,
      'summary', CASE WHEN json_type(value,'$.summary')='text' THEN value->>'summary' END,
      'artifacts', CASE WHEN json_type(value,'$.artifacts')='array' THEN value->'artifacts' END,
      'state', value->>'state', 'updated', value->>'updated'))
     FROM json_each(doc,'$.tasks') WHERE type='object' AND value->>'state'!='retired') AS tasks
  FROM boards
  WHERE state='running' AND updated BETWEEN 1 AND ? AND json_valid(doc)
    AND doc->>'schemaVersion'=2 AND doc->>'id'=id AND doc->>'state'=state AND doc->>'updated'=updated
    AND json_type(doc,'$.members')='array' AND json_type(doc,'$.tasks')='array'
  ORDER BY updated DESC`;

const states: Record<string, string> = {
  working: '工作中', idle: '空闲', waiting: '等待中', blocked: '受阻',
  submitted: '已提交', passed: '已通过',
};
type Member = { name: string; state: string; updated: number; thread: string; review?: string };
type Task = {
  id: string; assignee: string; state: string; updated: number;
  brief?: string; summary?: string; artifacts?: unknown[];
};

function workSteps(person: Member, tasks: Task[]) {
  const steps: WorkStep[] = [];
  function add(at: number, kind: WorkStep['kind'], input: unknown) {
    const text = kind === 'file' ? safeDetail(input) : safeProse(input);
    if (text) steps.push({ at, kind, text });
  }
  if (person.review) {
    const pending = person.state === 'working' || person.state === 'blocked';
    add(person.updated, pending ? 'progress' : 'result', person.review);
  }
  for (const task of tasks) {
    const done = task.state === 'submitted' || task.state === 'passed';
    add(task.updated, done ? 'result' : 'progress', task.summary);
    // Keep the public task description short. Member instructions and evidence stay in SQLite.
    add(task.updated, 'task', task.brief?.split(/[\r\n]|(?<=[。！？])|(?<=[.!?])\s/u, 1)[0]);
    for (const file of task.artifacts ?? []) {
      if (typeof file === 'string') add(task.updated, 'file', path.win32.basename(file));
    }
  }
  return steps.sort((a, b) => b.at - a.at).slice(0, 12);
}

function publicId(value: unknown): value is string {
  return typeof value === 'string' && /^(?!swi_|sk-|gh[pousr]_|xox[baprs]-)[a-z][a-z0-9_-]{0,30}$/.test(value);
}

function threadHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function workspace(project: unknown, root: unknown): project is string {
  if (typeof project !== 'string' || !path.isAbsolute(project) || /^[\\/]{2}|[\x00-\x1f]/.test(project)
      || path.normalize(project) !== project) return false;
  return process.platform === 'win32' ? /^[a-z]:\\/i.test(project) && root === project.toLowerCase() : root === project;
}

export function createSource(home: string) {
  const file = path.join(home, 'swarm', 'boards.sqlite');
  return async (): Promise<Activity[]> => {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true });
    const now = Date.now();
    const items: Activity[] = [];
    try {
      // The caller matches quiet boards to active Codex threads before expiring them.
      for (const row of db.prepare(projection).all(now)) {
        const { id, root, updated, project, owner } = row;
        if (typeof id !== 'string' || !/^sw_[0-9a-f]{16}$/.test(id) || !threadHash(owner)
            || typeof updated !== 'number' || !Number.isSafeInteger(updated) || !workspace(project, root)) continue;
        const members: Member[] = JSON.parse(row.members as string);
        const tasks: Task[] = JSON.parse(row.tasks as string);
        const lead = { name: 'coordinator', state: 'running', updated, thread: owner };
        for (const person of [lead, ...members]) {
          const { name, state, thread } = person;
          const coordinator = person === lead;
          if (!publicId(name) || !threadHash(thread)
              || !Number.isSafeInteger(person.updated) || person.updated <= 0 || person.updated > updated
              || (!coordinator && (name === 'coordinator' || !Object.hasOwn(states, state)))) continue;
          const assigned = tasks.filter(t => t.assignee === name && publicId(t.id) && Object.hasOwn(states, t.state)
            && Number.isSafeInteger(t.updated) && t.updated > 0 && t.updated <= updated);
          // Swarm's public member view prefers open work, then completed assignments.
          const open = assigned.filter(t => t.state !== 'submitted' && t.state !== 'passed');
          const shown = open.length ? open : assigned;
          const at = shown.reduce((time, task) => Math.max(time, task.updated), person.updated);
          const live = state === 'working' && now - at <= 90_000;
          const status = coordinator ? '团队更新' : state === 'working' && !live ? '暂无更新' : states[state];
          const ids = shown.slice(0, 3).map(t => t.id).join(' / ');
          const steps = workSteps(person, assigned);
          items.push({
            id: coordinator ? id : id + '-' + name, root: id, project, provider: 'codex', source: 'swarm',
            name: coordinator ? '协调人' : name, status, detail: ['Swarm', id.slice(-6), ids].filter(Boolean).join(' · '),
            thread, at, live, ...(steps.length ? { steps } : {}),
          });
        }
      }
    } finally {
      db.close();
    }
    return items;
  };
}
