import type { Floor } from '../floor.js';
import type { Ctx, Navigation } from './context.js';
import type { Client } from './client.js';
import { allScreensOf, floorView } from './views.js';

/** Picking the project whose boards you look at. There's one room: you never leave it. */
export function navigation(ctx: Ctx): Navigation {
  /**
   * Picks `floor` for `c`: they get its boards and checkout, and everyone sees which project they're
   * looking at. They stay where they stand in the room.
   */
  const goToFloor = (c: Client, floor: Floor) => {
    if (c.peer.project === floor.id) return;
    c.peer.project = floor.id;
    ctx.sendTo(c, { t: 'project.view', peers: [...ctx.clients.values()].map((o) => o.peer), ...floorView(ctx, floor) });
    allScreensOf(ctx, c);
    ctx.broadcast({ t: 'peer.update', peer: c.peer }, c.id);
    floor.arrived();
    floor.workers.wakeAll();
    ctx.floorsChanged();
  };

  /** The office has no project left to look at. */
  const toLobby = (c: Client) => {
    delete c.peer.project;
    ctx.sendTo(c, { t: 'project.view', peers: [...ctx.clients.values()].map((o) => o.peer), ...floorView(ctx, undefined) });
    allScreensOf(ctx, c);
    ctx.broadcast({ t: 'peer.update', peer: c.peer }, c.id);
  };

  return { goToFloor, toLobby };
}
