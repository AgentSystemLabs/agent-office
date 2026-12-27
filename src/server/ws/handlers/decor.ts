// Pictures on the room's walls.
import type { DecorClientMsg } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import { str } from '../../office/input.js';
import type { HandlerMap, RoomViewPieces } from './types.js';

export const decorView: RoomViewPieces['decor'] = (ctx) => ctx.room.decor.list();
export const decorChanged = (ctx: Ctx) => ctx.broadcast({ t: 'decor', items: ctx.room.decor.list() });

export const decorHandlers = {
  'decor.add'(ctx, c, msg) {
    const who = c.peer.name;
    const d = ctx.room.decor.add(msg.decor, who);
    if (typeof d === 'string') return ctx.warn(c, d);
    decorChanged(ctx);
    ctx.toastAll(`🖼️ ${who} hung ${d.title ? `“${d.title}”` : 'a picture'}`);
  },
  'decor.update'(ctx, c, msg) {
    const d = ctx.room.decor.update(str(msg.id, 32), msg.decor);
    if (typeof d === 'string') return ctx.warn(c, d);
    decorChanged(ctx);
  },
  'decor.remove'(ctx, c, msg) {
    const who = c.peer.name;
    const d = ctx.room.decor.remove(str(msg.id, 32));
    if (!d) return;
    decorChanged(ctx);
    ctx.toastAll(`${who} took down ${d.title ? `“${d.title}”` : 'a picture'}`);
  },
} satisfies HandlerMap<DecorClientMsg>;
