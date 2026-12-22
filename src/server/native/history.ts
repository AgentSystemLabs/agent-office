import path from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { isThreadId, type HistoryItem } from '../../shared/codex-office.js';
import { isAgentEffort, isValidCodexModel, type CodexEnvironment } from '../../shared/providers.js';
import { codexEnvironmentHome } from '../codex-environments.js';
import { nativeId, OfficeError, type Json, type Rpc } from './rpc.js';

const active = new Set<string>();
export const officeOwns = (thread: string) => active.has(thread.toLowerCase());

/** The reservation spans offices and floors. The OS closes it on crash. Native thread ownership
 * remains authoritative for CLI/Desktop: never force a resume, unlock a database or clone a rollout. */
export async function claim(thread: string): Promise<() => void> {
  if (!isThreadId(thread)) throw new OfficeError('session');
  const id = thread.toLowerCase();
  if (active.has(id)) throw new OfficeError('occupied');
  active.add(id);
  const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\agent-office-' + id :
    process.platform === 'linux' ? '\0agent-office-' + id : path.join(tmpdir(), 'agent-office-' + id + '.sock');
  const server = createServer(socket => socket.destroy());
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', () => reject(new OfficeError('occupied')));
      server.listen(pipe, resolve);
    });
    server.unref();
  } catch (e) { active.delete(id); throw e; }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    active.delete(id);
    server.close();
  };
}

export async function loaded(rpc: Rpc): Promise<Set<string>> {
  const set = new Set<string>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await rpc.request('thread/loaded/list', { cursor });
    if (!Array.isArray(page.data)) throw new OfficeError('protocol');
    for (const id of page.data) if (isThreadId(id)) set.add(id.toLowerCase());
    const next = page.nextCursor;
    if (next && (typeof next !== 'string' || next.length > 2048 || seen.has(next) || set.size > 20000 || seen.size >= 200)) throw new OfficeError('protocol');
    if (next) seen.add(next);
    cursor = next;
  } while (cursor);
  return set;
}

const sourceKinds = ['cli', 'vscode', 'exec', 'appServer'];
const valid = (x: Json, provider: CodexEnvironment) => x && isThreadId(x.id) &&
  x.modelProvider === nativeId(provider) && !x.parentThreadId && !x.attachedToThreadId && !x.ephemeral &&
  typeof x.cwd === 'string' && x.cwd.length <= 4000 && path.isAbsolute(x.cwd);

export function safeDisplay(text: string) {
  // Match the bearer token together with the scheme, including quoted headers in
  // JSON-encoded review requests. Never render an incomplete header with the value left over.
  return text.replace(/\bsk-[a-z0-9_-]{10,}|\b(?:bearer\s+|(?:[a-z0-9_-]*(?:api[-_]?key|access[-_]?token|auth[-_]?token|password)|authorization)\s*(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?\s*(?:(?:bearer|basic)\s+)?)[^\s"'\\]+/gi, '[…]');
}

/** The picker only returns index metadata. Never fall back to previews or expose a rollout path. */
export async function history(rpc: Rpc, provider: CodexEnvironment, cursor?: string): Promise<{ items: HistoryItem[]; next?: string }> {
  const open = await loaded(rpc);
  const page = await rpc.request('thread/list', { cursor, limit: 60, useStateDbOnly: true, archived: false,
    modelProviders: [nativeId(provider)], sourceKinds, sortKey: 'updated_at', sortDirection: 'desc' });
  const items: HistoryItem[] = [];
  if (!Array.isArray(page.data)) throw new OfficeError('protocol');
  for (const x of page.data) {
    if (!valid(x, provider) || safeDisplay(x.cwd) !== x.cwd) continue;
    items.push({
      id: x.id, cwd: x.cwd, updated: Number(x.updatedAt) || 0,
      title: typeof x.name === 'string' ? safeDisplay(x.name).slice(0, 200).replace(/[\p{Cc}\p{Cf}]/gu, ' ') : undefined,
      model: isValidCodexModel(x.model) ? x.model : undefined,
      effort: isAgentEffort(x.reasoningEffort) ? x.reasoningEffort : undefined,
      source: typeof x.source === 'string' && sourceKinds.includes(x.source) ? x.source : undefined,
      occupied: open.has(x.id.toLowerCase()) || officeOwns(x.id) || x.status?.type !== 'notLoaded',
    });
  }
  return { items, next: typeof page.nextCursor === 'string' && page.nextCursor.length < 2048 ? page.nextCursor : undefined };
}

/** Check membership and activity immediately before every resume, even on restart. */
export async function inspectSession(rpc: Rpc, provider: CodexEnvironment, id: string) {
  if (!isThreadId(id)) throw new OfficeError('session');
  const page = await rpc.request('thread/list', { limit: 1, includedThreadIds: [id], useStateDbOnly: true,
    archived: false, modelProviders: [nativeId(provider)], sourceKinds });
  const row = page.data?.find((x: Json) => x?.id === id);
  if (!valid(row, provider)) throw new OfficeError('missing');
  if (row.status?.type !== 'notLoaded' || (await loaded(rpc)).has(id.toLowerCase())) throw new OfficeError('occupied');
  return row as Json;
}

export function defaultFolder(project: string) {
  const data = process.env.AGENT_OFFICE_DATA_ROOT;
  const root = process.env.AGENT_OFFICE_WORK_ROOT;
  return root && data && !path.relative(data, project) ? root : project;
}

const inside = (base: string, file: string) => {
  const rel = path.relative(base, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
};

/** New desks in the data-only floor get their own project folders, never the office database.
 * A custom cwd is an explicit, existing local project. Never add writable roots for convenience. */
export function workingFolder(project: string, worker: string, selected?: string, isolated = false): string {
  let cwd = selected?.trim() || (isolated ? project : defaultFolder(project));
  if (!path.isAbsolute(cwd) || cwd.length > 4000 || safeDisplay(cwd) !== cwd || /[\p{Cc}\p{Cf}]/u.test(cwd) || /^(?:\\\\|\/\/)/.test(cwd)) throw new OfficeError('cwd');
  try {
    // Resolve the configured root *before* creating a desk. A junction into a protected
    // directory must never cause even an empty directory to be written there.
    const automatic = !selected && !isolated && !!path.relative(project, cwd);
    if (automatic && !/^[\da-f]{12}$/.test(worker)) throw new OfficeError('cwd');
    const base = realpathSync.native(cwd);
    const target = automatic ? path.join(base, worker) : base;
    const segments = target.toLowerCase().split(path.sep);
    const validTree = isolated && !path.relative(project, target) && segments.at(-3) === '.agent-office' && segments.at(-2) === 'worktrees';
    const protectedDirs = [codexEnvironmentHome('codex-plus'), codexEnvironmentHome('codex-fly'), process.env.AGENT_OFFICE_DATA_ROOT];
    if (!statSync(base).isDirectory() || path.parse(base).root === base || !path.relative(homedir(), base) ||
        (automatic && path.relative(cwd, base)) || /^(?:\\\\|\/\/)/.test(target) ||
        segments.some((n, i) => ['.codex', '.git', '.ssh'].includes(n) ||
          (n === '.agent-office' && (!validTree || i !== segments.length - 3))) ||
        protectedDirs.some(d => {
          if (!d) return false;
          let actual = d;
          try { actual = realpathSync.native(d); } catch { /* also guard an unavailable profile's path */ }
          return [actual, d].some(folder => inside(target, folder) || inside(folder, target));
        })) throw new OfficeError('cwd');
    if (automatic) {
      mkdirSync(target, { recursive: true, mode: 0o700 });
      if (!statSync(target).isDirectory() || path.relative(target, realpathSync.native(target))) throw new OfficeError('cwd');
    }
    return target;
  } catch { throw new OfficeError('cwd'); }
}
