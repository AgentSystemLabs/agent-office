import { join } from 'node:path';
import type { Floor } from './floor.js';
import { str } from './office/input.js';
import { TaskCards } from './task-cards.js';

export const cardsFor = (floor: Floor) => new TaskCards(join(floor.def.dir, '.agent-office'));

export function taskOwner(floor: Floor, value: unknown) {
  const worker = floor.workers.get(str(value, 32));
  if (!worker) throw new Error('Choose a worker on this floor.');
  return { id: worker.id, name: floor.plan.state().labels[worker.deskId]?.text || worker.name };
}
