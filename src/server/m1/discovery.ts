import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Activity } from '../../shared/m1.js';
import { createSource as codex, conversation as codexMessages } from '../discovery/codex.js';
import { createSource as agy, conversation as agyMessages } from '../discovery/agy.js';
import { createSource as teams } from '../discovery/teams.js';

type Source = { name: string; read: () => Promise<Activity[]> };

export function desktopSources(): Source[] {
  const home = process.env.CODEX_HOME || path.join(homedir(), '.codex');
  return [
    { name: 'Codex', read: codex(home) },
    { name: 'Swarm', read: teams(home) },
    { name: 'Antigravity', read: agy(path.join(homedir(), '.gemini')) },
  ];
}

function threadKey(row: Activity) {
  if (!row.thread) return;
  const hash = /^[a-f0-9]{64}$/.test(row.thread) ? row.thread : createHash('sha256').update(row.thread).digest('hex');
  return row.provider + ':' + hash;
}

// Correlate only explicit identities. Names, timestamps and directory alone are not enough.
export function combine(events: Activity[], discovered: Activity[], readers = new Map<string, Activity>()) {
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
    if (desktop && key && counts.get(key) === 1) {
      out.delete(desktop.id);
      aliases.set(desktop.id, team.id);
      const reader = readers.get(desktop.id);
      if (reader) readers.set(team.id, reader);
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

export function watchSources(sources: Source[]) {
  const states = sources.map((source) => ({
    ...source,
    rows: [] as Activity[],
    pending: false,
    error: false,
    last: 0,
    started: 0,
  }));
  let closed = false;
  const readers = new Map<string, Activity>();
  return {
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
      const page =
        row.provider === 'codex'
          ? await codexMessages(process.env.CODEX_HOME || path.join(homedir(), '.codex'), row.thread, before)
          : await agyMessages(path.join(homedir(), '.gemini'), row.thread, before);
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
      readers.clear();
      return {
        items: combine(
          events,
          available.flatMap((s) => s.rows),
          readers,
        ),
        errors: states.filter((s) => s.error || expired(s)).map((s) => s.name),
        scanning: states.some((s) => !s.last && !expired(s)),
      };
    },
    close() {
      closed = true;
      readers.clear();
      for (const s of states) s.rows = [];
    },
  };
}
