import type { Floor } from '../../floor.js';
import type { FloorView, RoomView } from '../../../shared/protocol.js';
import type { Ctx } from '../../office/context.js';
import type { Client } from '../../office/client.js';

/**
 * A handler for every message type in `M`, each given the message of its own type. A domain's map
 * `satisfies HandlerMap<ItsClientMsg>`, so a missing or misspelled type is a compile error.
 */
export type HandlerMap<M extends { t: string }> = { [K in M['t']]: (ctx: Ctx, c: Client, msg: Extract<M, { t: K }>) => void };

/**
 * What a feature does when someone leaves the office, for the state it keeps per person in the
 * room. The features run in the order ws/handlers/index.ts lists them.
 */
export interface FeatureHooks {
  /** `c` left the office (their socket closed): first this, for each feature... */
  closed?(ctx: Ctx, c: Client): void;
  /** ...then this, on every project, for each feature. */
  closedOn?(ctx: Ctx, c: Client, floor: Floor): void;
}

/** A piece of what someone picking a project is sent (see FloorView), or the lobby's when `floor` is undefined. */
export type ViewPieces = { [K in Exclude<keyof FloorView, keyof RoomView | 'floor'>]: (ctx: Ctx, floor: Floor | undefined) => FloorView[K] };

/** A piece of the room itself (see RoomView): the same for everyone, whichever project they're looking at. */
export type RoomViewPieces = { [K in keyof RoomView]: (ctx: Ctx) => RoomView[K] };
