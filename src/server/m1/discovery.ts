import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Activity } from '../../shared/m1.js';
import {
  createSource as codex,
  conversation as codexMessages,
  linkedThreads,
  linkedMember,
} from '../discovery/codex.js';
import { codexOnline } from '../discovery/native-codex.js';
import { createSource as agy, conversation as agyMessages } from '../discovery/agy.js';
import { createSource as teams } from '../discovery/teams.js';
import { deliveryService, folderKey } from './delivery.js';

type Source = {
  projects?: ReadonlySet<string>;
  name: string;
  read: () => Promise<Activity[]>;
  links?: (keys: Set<string>) => Promise<Map<string, string>>;
  member?: (thread: string, hash: string) => Promise<Activity | undefined>;
  online?: () => Promise<boolean>;
};

// A linked worktree runs the office while the desktop app may still own the main checkout.
function projectFolders(project: string) {
  const projects = new Set([folderKey(project)]);
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: project,
      windowsHide: true,
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (path.isAbsolute(common) && !/^[\\/]{2}/.test(common) && path.basename(common) === '.git') {
      const main = realpathSync.native(path.dirname(common));
      const local = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: project,
        windowsHide: true,
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
      }).trim();
      if (folderKey(local) === folderKey(project)) projects.add(folderKey(main));
    }
  } catch {
    /* Non-Git folders use only the selected project. */
  }
  return projects;
}

export function desktopSources(project = process.cwd()): Source[] {
  const home = process.env.CODEX_HOME || path.join(homedir(), '.codex');
  const projects = projectFolders(project);
  const desktop = codex(home, projects),
    gravity = agy(path.join(homedir(), '.gemini'), projects);
  const normalize = async (read: () => Promise<Activity[]>) =>
    (await read()).map((row) => {
      if (row.project && process.platform === 'win32' && /^[a-z]:/i.test(row.project))
        return { ...row, project: row.project[0].toUpperCase() + row.project.slice(1) };
      return row;
    });
  return [
    { name: 'Codex', read: () => normalize(desktop), online: codexOnline, projects },
    {
      name: 'Swarm',
      read: teams(home),
      links: (keys) => linkedThreads(home, keys),
      member: (thread, hash) => linkedMember(home, thread, hash),
    },
    { name: 'Antigravity', read: () => normalize(gravity), projects },
  ];
}

function threadKey(row: Activity) {
  if (!row.thread) return;
  const hash = /^[a-f0-9]{64}$/.test(row.thread) ? row.thread : createHash('sha256').update(row.thread).digest('hex');
  return row.provider + ':' + hash;
}

// Correlate only explicit identities. Names, timestamps and directory alone are not enough.
export function combine(
  events: Activity[],
  discovered: Activity[],
  readers = new Map<string, Activity>(),
  members = new Map<string, Activity>(),
) {
  const out = new Map<string, Activity>();
  const byThread = new Map<string, Activity>();
  for (const row of discovered) {
    if (row.source === 'swarm') continue;
    const { thread: _, seat: __, ...item } = row;
    if (row.thread) readers.set(item.id, row);
    const key = threadKey(row);
    if (key) byThread.set(key, item);
    out.set(item.id, item);
  }
  const active = new Set<string>();
  for (const team of discovered) {
    if (team.source !== 'swarm') continue;
    const person = byThread.get(threadKey(team) ?? '');
    if (Date.now() - team.at <= 300_000 || (team.root !== team.id && person?.live)) active.add(team.root);
  }
  // An office can be in a separate worktree from its originating desktop session.
  // An exact local thread match is stronger than the working directory.
  const aliases = new Map<string, string>();
  const groups = discovered.filter((t) => t.source === 'swarm' && active.has(t.root));
  const counts = new Map<string, number>();
  for (const team of groups) {
    const key = threadKey(team);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const row of groups) {
    const { thread: _, seat: __, ...team } = row;
    const key = threadKey(row);
    const desktop = key && byThread.get(key);
    if (key && counts.get(key) === 1) members.set(row.id, row);
    if (desktop && key && counts.get(key) === 1) {
      out.delete(desktop.id);
      aliases.set(desktop.id, team.id);
      const reader = readers.get(desktop.id);
      if (reader) {
        readers.set(team.id, reader);
        readers.delete(desktop.id);
      }
      team.detail = [team.detail, desktop.detail].filter(Boolean).join(' · ');
      const entries = [...(team.steps ?? []), ...(desktop.steps ?? [])].sort((a, b) => b.at - a.at);
      // Keep the assignment visible even after a sequence of tool calls.
      const task = entries.find((step) => step.kind === 'task');
      team.steps = entries.slice(0, 12);
      if (task && !team.steps.includes(task)) team.steps[11] = task;
      if (desktop.at >= team.at || (desktop.live && team.id === team.root)) {
        team.at = desktop.at;
        team.status = desktop.status;
        team.live = desktop.live;
      }
    }
    out.set(team.id, team);
  }
  for (const event of events) {
    const id = aliases.get(event.id) ?? event.id;
    const match = out.get(id);
    if (event.seat !== undefined) {
      out.delete(id);
      readers.delete(id);
      members.delete(id);
      out.set(event.id, event);
    } else if (!match) out.set(id, event);
    else if (!event.id.startsWith('sw_') && event.at > match.at) {
      out.set(id, { ...match, at: event.at, detail: event.detail, status: event.status, live: event.live });
    }
  }
  return [...out.values()].map((row) =>
    readers.has(row.id) && row.seat === undefined ? { ...row, readable: true } : row,
  );
}

export function directory(events: Activity[], rows: Activity[]) {
  const readers = new Map<string, Activity>(),
    members = new Map<string, Activity>();
  const items = combine(events, rows, readers, members);
  return { items, readers, members };
}

export function watchSources(sources: Source[], dataDir?: string) {
  const projects = sources.find((s) => s.projects)?.projects;
  function view(events: Activity[], rows: Activity[]) {
    const result = directory(events, rows);
    // Keep verified team members beside their actual desktop lead, without moving unrelated worktrees.
    if (projects && projects.size > 1)
      for (const item of result.items) {
        if (item.source !== 'swarm' || !item.project || !projects.has(folderKey(item.project))) continue;
        const owner = result.readers.get(item.root);
        if (owner?.project && owner.id === owner.root && projects.has(folderKey(owner.project)))
          item.project = owner.project;
      }
    return { ...result, projects };
  }
  const states = sources.map((source) => ({
    ...source,
    rows: [] as Activity[],
    pending: false,
    error: false,
    last: 0,
    started: 0,
  }));
  let closed = false;
  const online = sources.find((s) => s.online)?.online;
  const links = sources.find((s) => s.links)?.links;
  const memberLog = sources.find((s) => s.member)?.member;
  const checkedMembers = new Map<string, Activity>();
  function attach(dir: ReturnType<typeof directory>, id: string, child?: Activity) {
    const member = dir.members.get(id);
    const owner = member && dir.readers.get(member.root);
    if (
      !member ||
      member.id === member.root ||
      !child ||
      !owner ||
      owner.id !== owner.root ||
      child.root !== owner.id ||
      child.id === child.root ||
      child.source !== 'codex' ||
      threadKey(member) !== threadKey(child) ||
      dir.readers.has(id)
    )
      return;
    dir.readers.set(id, child);
    const desk = dir.items.find((r) => r.id === id);
    if (desk) desk.readable = true;
  }
  let ready = false,
    checking = false,
    checked = 0;
  let known = new Map<string, string>(),
    linking = false,
    linked = 0;
  let readers = new Map<string, Activity>();
  const delivery = deliveryService(
    async (id) => {
      const rows = await Promise.all(sources.map((source) => source.read().catch(() => [])));
      const dir = view([], rows.flat());
      const thread = checkedMembers.get(id)?.thread;
      const hash = dir.members.get(id)?.thread;
      if (memberLog && thread && hash && !dir.readers.has(id))
        attach(dir, id, await memberLog(thread, hash).catch(() => undefined));
      return dir;
    },
    undefined,
    undefined,
    () => ready,
    undefined,
    dataDir,
  );
  function refreshCodex(active: ReturnType<typeof directory>, now: number) {
    if (closed) return;
    if (
      online &&
      !checking &&
      now - checked > (ready ? 30000 : 10000) &&
      active.items.some((row) => row.provider === 'codex')
    ) {
      checking = true;
      void online()
        .catch(() => false)
        .then((ok) => {
          ready = ok;
          checking = false;
          checked = Date.now();
        });
    }
    if (!links || linking || now - linked < 5000) return;
    const missing = new Set<string>();
    for (const [id, member] of active.members) if (member.thread && !active.readers.has(id)) missing.add(member.thread);
    if (!missing.size) {
      known.clear();
      return;
    }
    linking = true;
    void links(missing)
      .catch(() => new Map<string, string>())
      .then((map) => {
        if (!closed) known = map;
        linked = Date.now();
        linking = false;
      });
  }
  return {
    enable: delivery.enable,
    enableSidecar: delivery.enableSidecar,
    submit: delivery.submit,
    codexLink(id: string) {
      const row = readers.get(id);
      if (
        closed ||
        row?.provider !== 'codex' ||
        !row.thread ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.thread)
      )
        return;
      return 'codex://threads/' + row.thread;
    },
    async conversation(id: string, before?: number) {
      const row = readers.get(id);
      if (!row?.thread || closed) throw Error('该会话暂无可读取的对话。');
      if (before === undefined) {
        if (memberLog && row.source === 'swarm' && row.id !== row.root) {
          const child = await memberLog(row.thread, createHash('sha256').update(row.thread).digest('hex')).catch(
            () => undefined,
          );
          if (child && readers.get(id)?.thread === row.thread && !closed) checkedMembers.set(id, child);
        }
        delivery.probe(checkedMembers.get(id) ?? row, id);
      }
      const page =
        row.provider === 'codex'
          ? await codexMessages(
              process.env.CODEX_HOME || path.join(homedir(), '.codex'),
              row.thread,
              before,
              row.source === 'swarm' || row.codexIdle || checkedMembers.has(id)
                ? createHash('sha256').update(row.thread).digest('hex')
                : undefined,
              delivery.replies(row.thread),
            )
          : await agyMessages(path.join(homedir(), '.gemini'), row.thread, before, {
              projects,
              receipts: delivery.replies(row.thread),
            });
      if (readers.get(id)?.thread !== row.thread) throw Error('会话关联已经变更。');
      return page;
    },
    poll() {
      if (closed) return;
      for (const s of states) {
        if (s.pending || Date.now() - s.last < (s.error ? 5000 : 1200)) continue;
        s.pending = true;
        s.started = Date.now();
        void (async () => {
          try {
            const rows = await s.read();
            if (!closed) s.rows = rows;
            s.error = false;
          } catch {
            s.error = true;
            s.rows = [];
          } finally {
            s.pending = false;
            s.last = Date.now();
          }
        })();
      }
    },
    snapshot(events: Activity[]) {
      const now = Date.now();
      const expired = (s: (typeof states)[number]) => s.pending && now - s.started > 15000;
      const available = states.filter((s) => !expired(s) && now - s.last < 30000);
      const active = view(
        events,
        available.flatMap((s) => s.rows),
      );
      refreshCodex(active, now);
      for (const [id, child] of checkedMembers) {
        const hash = active.members.get(id)?.thread;
        if (!hash || known.get(hash) !== child.thread || active.readers.has(id)) checkedMembers.delete(id);
        else attach(active, id, child);
      }
      // An index-only match grants history for a current board member, never a new input route.
      readers = new Map(active.readers);
      const items = delivery.describe(active).map((row) => {
        const member = active.members.get(row.id);
        const thread = member?.thread && known.get(member.thread);
        if (
          !member ||
          !thread ||
          readers.has(row.id) ||
          row.seat !== undefined ||
          threadKey({ ...member, thread }) !== threadKey(member)
        )
          return row;
        readers.set(row.id, { ...member, thread });
        return { ...row, readable: true };
      });
      return {
        items,
        errors: states.filter((s) => s.error || expired(s)).map((s) => s.name),
        scanning: states.some((s) => !s.last && !expired(s)),
      };
    },
    close() {
      closed = true;
      delivery.close();
      readers.clear();
      for (const s of states) s.rows = [];
    },
  };
}
