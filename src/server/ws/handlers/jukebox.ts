// The lounge jukebox.
import { JUKEBOX_TUNES, STREAM } from '../../../shared/jukebox.js';
import type { JukeboxClientMsg } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import type { HandlerMap, RoomViewPieces } from './types.js';

export const jukeboxView: RoomViewPieces['jukebox'] = (ctx) => ctx.room.jukebox.state();
export const jukeboxChanged = (ctx: Ctx) => ctx.broadcast({ t: 'jukebox', state: ctx.room.jukebox.state() });

export const jukeboxHandlers = {
  'jukebox.play'(ctx, c, msg) {
    const who = c.peer.name;
    const r = ctx.room.jukebox.play({ track: msg.track, url: msg.url }, who);
    if ('error' in r) return ctx.warn(c, r.error);
    if (!r.changed) return;
    jukeboxChanged(ctx);
    ctx.toastAll(ctx.room.jukebox.state().track === STREAM ? `📻 ${who} tuned the jukebox to ${ctx.room.jukebox.title()}` : `🎵 ${who} put on “${ctx.room.jukebox.title()}”`);
  },
  'jukebox.skip'(ctx, c) {
    const who = c.peer.name;
    ctx.room.jukebox.skip(who);
    jukeboxChanged(ctx);
    ctx.toastAll(`⏭️ ${who} skipped to “${ctx.room.jukebox.title()}”`);
  },
  'jukebox.stop'(ctx, c) {
    const who = c.peer.name;
    if (!ctx.room.jukebox.stop(who)) return;
    jukeboxChanged(ctx);
    ctx.toastAll(`🔇 ${who} turned the jukebox off`);
  },
} satisfies HandlerMap<JukeboxClientMsg>;
