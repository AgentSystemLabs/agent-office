// Lookups most handlers start with.
import type { Floor } from '../../floor.js';
import type { Ctx } from '../../office/context.js';
import type { Client } from '../../office/client.js';
import { str } from '../../office/input.js';

/** The project `c` is looking at, or a note to them that they have to pick one. */
export const here = (ctx: Ctx, c: Client): Floor | undefined => {
  const f = ctx.floorOf(c);
  if (!f) ctx.warn(c, 'Pick a project first');
  return f;
};

/** A worker by id, with the project it belongs to. */
export const workerOf = (ctx: Ctx, id: unknown) => {
  const wid = str(id, 32);
  const floor = ctx.workerFloor(wid);
  return floor ? { wid, floor, info: floor.workers.get(wid)! } : undefined;
};
