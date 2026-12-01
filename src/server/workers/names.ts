// Renaming a worker (the ✏️ on its row in the workers list, see ws/handlers/workers.ts).
import { DESK_BY_ID } from '../../shared/layout.js';
import type { Worker } from './types.js';

/** The longest name a worker can be given; the client's rename window caps its input the same. */
export const MAX_WORKER_NAME = 24;

const SHELL = / 🐚$/;

/**
 * Gives `w` another name, unique (ignoring case) among `all`, the workers on its floor. Only its name
 * changes: its branch, worktree and session keep the ones it was hired with. A shell keeps its 🐚, and
 * the board agents keep their names. `changed` runs when the name did change. Returns why it can't.
 */
export function renameWorker(all: Iterable<Worker>, w: Worker, raw: string, changed: () => void): string | undefined {
  if (DESK_BY_ID.get(w.info.deskId)?.station) return 'The board agents keep their names';
  const name = raw.replace(/\s+/g, ' ').trim().replace(SHELL, '');
  if (!name) return 'Give it a name';
  if ([...name].length > MAX_WORKER_NAME) return `Names are ${MAX_WORKER_NAME} characters at most`;
  for (const o of all) if (o !== w && o.info.name.replace(SHELL, '').toLowerCase() === name.toLowerCase()) return `There's already a ${name} on this floor`;
  const next = name + (w.info.kind === 'shell' ? ' 🐚' : '');
  if (w.info.name === next) return undefined;
  w.info.name = next;
  changed();
  return undefined;
}
