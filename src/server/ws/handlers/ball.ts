// The basketball by the room's hoop.
import type { BallClientMsg } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import type { Client } from '../../office/client.js';
import { num } from '../../office/input.js';
import type { FeatureHooks, HandlerMap, RoomViewPieces } from './types.js';

export const ballView: RoomViewPieces['ball'] = (ctx) => ctx.room.court.state();
export const ballChanged = (ctx: Ctx) => ctx.broadcast({ t: 'ball', ball: ctx.room.court.state() });

/** Picking the ball up, or throwing it. */
function ball(ctx: Ctx, c: Client, msg: BallClientMsg) {
  const changed = msg.t === 'ball.take' ? ctx.room.court.take(c.id) : ctx.room.court.throw(c.id, { x: num(msg.x), y: num(msg.y), z: num(msg.z), vx: num(msg.vx), vy: num(msg.vy), vz: num(msg.vz) });
  // Whoever didn't get it (someone else caught it first) is told where it really is.
  if (changed) ballChanged(ctx);
  else ctx.sendTo(c, { t: 'ball', ball: ctx.room.court.state() });
}

export const ballHandlers = {
  'ball.take': ball,
  'ball.throw': ball,
} satisfies HandlerMap<BallClientMsg>;

export const ballHooks: FeatureHooks = {
  closed(ctx, c) {
    if (ctx.room.court.left(c.id)) ballChanged(ctx);
  },
};
