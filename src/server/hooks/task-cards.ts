import type http from 'node:http';
import { TASK_CARD_LIMITS as limits, type TaskCardAction } from '../../shared/protocol/task-cards.js';
import { readBody, send } from '../http/util.js';
import type { Ctx } from '../office/context.js';
import { str } from '../office/input.js';
import { cardsFor, taskOwner } from '../task-card-floor.js';

export async function taskCardsHook(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const workerId = url.searchParams.get('worker') ?? '';
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const floor = ctx.workerFloor(workerId);
  const worker = floor?.workers.authenticate(workerId, token);
  if (!floor || !worker) return send(res, 401, { error: 'This must be called using a worker’s own office credentials.' });
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST with a task card operation.' });

  try {
    const input = JSON.parse(await readBody(req, 12_000)) as Record<string, unknown>;
    const cards = cardsFor(floor);
    const find = (id: unknown) => {
      const card = cards.get(str(id, 36));
      if (!card) throw new Error('Unknown task card.');
      return card;
    };
    if (input.operation === 'list') return send(res, 200, { floor: floor.id, worker: worker.id, cards: cards.list() });
    if (input.operation === 'open') return send(res, 200, { card: find(input.id) });

    let card;
    if (input.operation === 'create') {
      const parent = input.parentId ? find(input.parentId) : undefined;
      if (parent && parent.owner.id !== worker.id) throw new Error('Only the owner may delegate subtasks under this objective.');
      const owner = taskOwner(floor, parent ? input.workerId ?? worker.id : worker.id);
      if (!parent && input.workerId && input.workerId !== worker.id) throw new Error('Create a goal you own, then delegate its subtasks.');
      card = cards.create(str(input.title, limits.title + 1).trim(), str(input.brief, limits.brief + 1).trim(),
        owner, taskOwner(floor, worker.id).name, parent?.id, str(input.skills, limits.skills + 1).trim());
    } else if (input.operation === 'change') {
      const previous = find(input.id);
      if (previous.owner.id !== worker.id) throw new Error('Only the owner may record activity or hand off this card.');
      const action = input.action as TaskCardAction;
      card = cards.change(previous.id, Number(input.revision), {
        action, note: str(input.note, limits.note + 1).trim(), evidence: str(input.evidence, limits.evidence + 1).trim() || undefined,
        owner: action === 'handoff' ? taskOwner(floor, input.workerId) : undefined,
      }, taskOwner(floor, worker.id).name);
    } else {
      throw new Error('Use list, open, create or change.');
    }
    ctx.toFloor(floor, { t: 'taskCards.list', floor: floor.id, cards: cards.list() });
    return send(res, 200, { card });
  } catch (err) {
    return send(res, 400, { error: (err as Error).message });
  }
}
