// The room's plan: the signs over its desks, and how far its back office is built out.
import { DESK_BY_ID } from '../../../shared/layout.js';
import type { PlanClientMsg } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import { str } from '../../office/input.js';
import type { HandlerMap, RoomViewPieces } from './types.js';

export const planView: RoomViewPieces['plan'] = (ctx) => ctx.room.plan.state();

/** The room's signs or back office changed: everyone in the room sees it. */
const planChanged = (ctx: Ctx) => {
  ctx.broadcast({ t: 'plan', plan: ctx.room.plan.state() });
  ctx.floorsChanged();
};

/** Whether anyone at all (any project's) is at `deskId`. */
const deskBusy = (ctx: Ctx, id: string): boolean => [...ctx.floors.values()].some((f) => f.workers.deskOccupied(id));

export const planHandlers = {
  'desk.label'(ctx, c, msg) {
    const who = c.peer.name;
    const deskId = str(msg.deskId, 32);
    const r = ctx.room.plan.label(deskId, msg.text, msg.color, who);
    if (typeof r === 'string') return ctx.warn(c, r);
    if (!r.label && !r.old) return;
    planChanged(ctx);
    const desk = DESK_BY_ID.get(deskId)?.label ?? 'a desk';
    if (r.label && r.label.text !== r.old?.text) ctx.toastAll(`🪧 ${who} hung a sign over ${desk}: “${r.label.text}”`);
    else if (!r.label) ctx.toastAll(`🪧 ${who} took the “${r.old!.text}” sign down from ${desk}`);
  },
  'floor.expand'(ctx, c) {
    const who = c.peer.name;
    const r = ctx.room.plan.expand();
    if (typeof r === 'string') return ctx.warn(c, r);
    planChanged(ctx);
    ctx.toastAll(`🔨 ${who} knocked out the back wall: ${r.map((id) => DESK_BY_ID.get(id)?.label).join(' and ')} are ready for workers`);
  },
  'floor.shrink'(ctx, c) {
    const who = c.peer.name;
    const r = ctx.room.plan.shrink((id) => deskBusy(ctx, id));
    if (typeof r === 'string') return ctx.warn(c, r);
    planChanged(ctx);
    ctx.toastAll(`🧱 ${who} walled the back office back up, and ${r.map((id) => DESK_BY_ID.get(id)?.label).join(' and ')} went with it`);
  },
} satisfies HandlerMap<PlanClientMsg>;
