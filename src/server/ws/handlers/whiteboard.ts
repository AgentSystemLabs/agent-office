// The room's whiteboard: who's drawing, and what they draw.
import { WebSocket } from 'ws';
import type { ServerMsg, WhiteboardClientMsg } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import { throttle, type Client } from '../../office/client.js';
import { num } from '../../office/input.js';
import type { FeatureHooks, HandlerMap, RoomViewPieces } from './types.js';

/** Everyone who has the whiteboard open. */
const drawers = new WeakSet<Client>();

/** Who has the whiteboard open. */
export const drawing = (ctx: Ctx): string[] => [...ctx.clients.values()].filter((c) => drawers.has(c)).map((c) => c.id);
export const whiteboardView: RoomViewPieces['whiteboard'] = (ctx) => ({ elements: ctx.room.whiteboard.scene(), people: drawing(ctx) });
export const drawingChanged = (ctx: Ctx) => {
  ctx.broadcast({ t: 'wb.people', people: drawing(ctx) });
};

/** Opening the whiteboard, or closing it. */
function openOrClose(ctx: Ctx, c: Client, msg: Extract<WhiteboardClientMsg, { t: 'wb.open' | 'wb.close' }>) {
  const open = msg.t === 'wb.open';
  if (open === drawers.has(c)) return;
  if (open) drawers.add(c);
  else drawers.delete(c);
  drawingChanged(ctx);
}

export const whiteboardHandlers = {
  'wb.open': openOrClose,
  'wb.close': openOrClose,
  'wb.update'(ctx, c, msg) {
    const { accepted, error } = ctx.room.whiteboard.apply(msg.elements);
    if (accepted.length) ctx.toNeighbors(c, { t: 'wb.update', elements: accepted });
    ctx.warn(c, error);
  },
  'wb.pointer'(ctx, c, msg) {
    if (!drawers.has(c) || !throttle(c, 'wb.pointer', 25)) return;
    const selected = Array.isArray(msg.selected) ? msg.selected.filter((s): s is string => typeof s === 'string').slice(0, 200).map((s) => s.slice(0, 100)) : undefined;
    const pointer: ServerMsg = { t: 'wb.pointer', id: c.id, x: num(msg.x), y: num(msg.y), tool: msg.tool === 'laser' ? 'laser' : 'pointer', button: msg.button === 'down' ? 'down' : 'up', selected };
    const json = JSON.stringify(pointer);
    for (const o of ctx.clients.values()) {
      if (o.id === c.id || !drawers.has(o) || o.ws.readyState !== WebSocket.OPEN || o.ws.bufferedAmount > 1024 * 1024) continue;
      o.ws.send(json);
    }
  },
} satisfies HandlerMap<WhiteboardClientMsg>;

export const whiteboardHooks: FeatureHooks = {
  closed(ctx, c) {
    const wasDrawing = drawers.has(c);
    drawers.delete(c);
    if (wasDrawing) drawingChanged(ctx);
  },
};
