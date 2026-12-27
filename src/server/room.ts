// The room itself: what stands in it and happens in it, whoever's project you're looking at. There
// is one room, one set of desks, one dog, one whiteboard, one arcade cabinet, one meeting table.

import { Decor } from './decor.js';
import { Dog } from './dog.js';
import { Court } from './court.js';
import { Jail } from './jail.js';
import { Jukebox } from './jukebox.js';
import { Whiteboard } from './whiteboard.js';
import { MeetingRoom } from './meetings.js';
import { FloorPlanStore } from './floorplan.js';
import type { Ctx } from './office/context.js';
import type { WorkerInfo } from '../shared/protocol.js';

/**
 * The room, shared by every project: the signs over its desks and how far its back office is built
 * out, the pictures on its walls, the jukebox, the whiteboard, the arcade cabinet, the basketball
 * hoop, the dog, the meeting room and the dungeon.
 */
export class Room {
  readonly plan: FloorPlanStore;
  readonly decor: Decor;
  readonly jukebox: Jukebox;
  readonly whiteboard: Whiteboard;
  readonly court = new Court();
  readonly jail: Jail;
  readonly dog: Dog;
  readonly meetings: MeetingRoom;

  constructor(private ctx: Ctx) {
    const dataDir = ctx.cfg.dataDir;
    this.plan = new FloorPlanStore(dataDir);
    this.decor = new Decor(dataDir);
    this.jukebox = new Jukebox(dataDir);
    this.whiteboard = new Whiteboard(dataDir);
    this.jail = new Jail(dataDir);
    this.dog = new Dog('office', dataDir, {
      // Every project's workers: they're all in this one room.
      workers: () => this.workers(),
      people: () => [...this.ctx.clients.values()].map((c) => c.peer),
      send: (dog) => this.ctx.broadcast({ t: 'dog', dog }),
      wing: () => this.plan.wing,
    });
    // A meeting runs in the checkout of the project whoever called it is looking at (see meetings.ts):
    // the room keeps which one that was for as long as the meeting is on.
    this.meetings = new MeetingRoom(dataDir, {
      update: (state) => this.ctx.broadcast({ t: 'meeting', state }),
      toast: (text, level) => this.ctx.toastAll(text, level),
      hiringPaused: () => this.ctx.ledger.hiringPaused,
      postReview: () => Promise.reject(new Error('No project for the meeting')),
      prompt: (id) => this.ctx.prompts.text(id),
    });
  }

  /** Every worker in the room, whichever project they belong to. */
  workers(): WorkerInfo[] {
    return [...this.ctx.floors.values()].flatMap((f) => f.workers.list());
  }

  stop() {
    this.dog.stop();
    this.meetings.shutdown();
    this.whiteboard.flush();
  }
}

/** Where the room's own data goes: the office's own folder, not any one project's checkout. */
export function roomDataDir(ctx: Ctx): string {
  return ctx.cfg.dataDir;
}
