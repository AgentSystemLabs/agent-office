import type { Floor } from '../floor.js';
import type { FloorView } from '../../shared/protocol.js';
import { views, roomViews } from '../ws/handlers/index.js';
import type { Ctx } from './context.js';
import type { Client } from './client.js';

/**
 * Everything the room shows for the project `floor` (whoever just arrived, or whoever just picked
 * it): the project's boards and checkout, and the room they all share.
 */
export const floorView = (ctx: Ctx, floor: Floor | undefined): FloorView => {
  const view: Record<string, unknown> = { floor: floor?.id ?? null };
  for (const [key, piece] of Object.entries(views)) view[key] = piece(ctx, floor);
  for (const [key, piece] of Object.entries(roomViews)) view[key] = piece(ctx);
  return view as unknown as FloorView;
};

export const screensOf = (ctx: Ctx, c: Client, floor: Floor | undefined) => {
  for (const { workerId, frame } of floor?.workers.fullScreens() ?? []) ctx.sendTo(c, { t: 'screen', workerId, ...frame, full: true });
};

/** Every worker of every project's terminal: they're all in the room together. */
export const allScreensOf = (ctx: Ctx, c: Client) => {
  for (const f of ctx.floors.values()) screensOf(ctx, c, f);
};
