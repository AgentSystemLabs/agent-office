// Renaming a worker (the ✏️ on its row in the workers list, see ws/handlers/workers.ts).
import { DESK_BY_ID } from '../../shared/layout.js';
import { MAX_WORKER_NAME } from '../../shared/worker-names.js';
import type { Worker } from './types.js';
import { NAMES } from './worker.js';

const SHELL = / 🐚$/;

function nameKey(name: string): string {
  return name.replace(SHELL, '').toLowerCase();
}

function checkedName(raw: string, used: ReadonlySet<string>): { name: string } | { error: string } {
  const name = raw.replace(/\s+/g, ' ').trim().replace(SHELL, '');
  if (!name) return { error: 'Give it a name' };
  if ([...name].length > MAX_WORKER_NAME) return { error: `Names are ${MAX_WORKER_NAME} characters at most` };
  if (used.has(name.toLowerCase())) return { error: `There's already a ${name} on this floor` };
  return { name };
}

export function hireName(all: readonly Worker[], raw?: string, stationName?: string): { name: string } | { error: string } {
  const used = new Set(all.map((w) => nameKey(w.info.name)));
  if (raw?.trim()) return stationName ? { error: 'The board agents keep their names' } : checkedName(raw, used);
  if (stationName) return { name: stationName };
  const available = NAMES.find((name) => !used.has(nameKey(name)));
  if (available) return { name: available };
  let number = all.length + 1;
  while (used.has(nameKey(`Worker ${number}`))) number++;
  return { name: `Worker ${number}` };
}

export function workerSlug(name: string, id: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'worker';
  return `${base}-${id.slice(0, 4)}`;
}

/**
 * Gives `w` another name, unique (ignoring case) among `all`, the workers on its floor. Only its name
 * changes: its branch, worktree and session keep the ones it was hired with. A shell keeps its 🐚, and
 * the board agents keep their names. `changed` runs when the name did change. Returns why it can't.
 */
export function renameWorker(all: Iterable<Worker>, w: Worker, raw: string, changed: () => void): string | undefined {
  if (DESK_BY_ID.get(w.info.deskId)?.station) return 'The board agents keep their names';
  const used = new Set([...all].filter((o) => o !== w).map((o) => nameKey(o.info.name)));
  const result = checkedName(raw, used);
  if ('error' in result) return result.error;
  const next = result.name + (w.info.kind === 'shell' ? ' 🐚' : '');
  if (w.info.name === next) return undefined;
  w.info.name = next;
  changed();
  return undefined;
}
