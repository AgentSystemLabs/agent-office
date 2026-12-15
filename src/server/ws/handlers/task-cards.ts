import { TASK_CARD_LIMITS as limits, type TaskCard, type TaskCardsClientMsg } from '../../../shared/protocol/task-cards.js';
import type { Floor } from '../../floor.js';
import type { Client } from '../../office/client.js';
import type { Ctx } from '../../office/context.js';
import { str } from '../../office/input.js';
import type { TaskCards } from '../../task-cards.js';
import { cardsFor, taskOwner } from '../../task-card-floor.js';
import { here } from './common.js';
import type { HandlerMap } from './types.js';

function useCards(ctx: Ctx, c: Client, fn: (cards: TaskCards, floor: Floor) => void) {
  const floor = here(ctx, c);
  if (!floor) return;
  try {
    fn(cardsFor(floor), floor);
  } catch (err) {
    ctx.sendTo(c, { t: 'taskCards.error', floor: floor.id, text: (err as Error).message });
  }
}

function saved(ctx: Ctx, c: Client, floor: Floor, cards: TaskCards, card: TaskCard) {
  ctx.sendTo(c, { t: 'taskCards.open', floor: floor.id, card, saved: true });
  ctx.toFloor(floor, { t: 'taskCards.list', floor: floor.id, cards: cards.list() });
}

export const taskCardsHandlers = {
  'taskCards.list'(ctx, c) {
    useCards(ctx, c, (cards, floor) => ctx.sendTo(c, { t: 'taskCards.list', floor: floor.id, cards: cards.list() }));
  },
  'taskCards.open'(ctx, c, msg) {
    useCards(ctx, c, (cards, floor) => {
      const card = cards.get(str(msg.id, 36));
      if (!card) throw new Error('This task card is no longer available.');
      ctx.sendTo(c, { t: 'taskCards.open', floor: floor.id, card });
    });
  },
  'taskCards.create'(ctx, c, msg) {
    useCards(ctx, c, (cards, floor) => {
      if (msg.floor !== floor.id) throw new Error('Switch back to the task’s floor before editing it.');
      const card = cards.create(str(msg.title, limits.title + 1).trim(), str(msg.brief, limits.brief + 1).trim(), taskOwner(floor, msg.workerId), c.peer.name, str(msg.parentId, 36) || undefined, str(msg.skills, limits.skills + 1).trim());
      saved(ctx, c, floor, cards, card);
    });
  },
  'taskCards.change'(ctx, c, msg) {
    useCards(ctx, c, (cards, floor) => {
      if (msg.floor !== floor.id) throw new Error('Switch back to the task’s floor before editing it.');
      const card = cards.change(str(msg.id, 36), msg.revision, {
        action: msg.action,
        note: str(msg.note, limits.note + 1).trim(),
        evidence: str(msg.evidence, limits.evidence + 1).trim() || undefined,
        owner: msg.action === 'handoff' ? taskOwner(floor, msg.workerId) : undefined,
      }, c.peer.name);
      saved(ctx, c, floor, cards, card);
    });
  },
} satisfies HandlerMap<TaskCardsClientMsg>;
