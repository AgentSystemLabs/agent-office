/**
 * Where you are, and putting you somewhere: on your feet at a spot, where a map has you come in,
 * up on its throne; and where you're standing, to come back to.
 */
import { FLOOR, WALL_HEIGHT, inWing } from '../../shared/layout';
import { rememberSpot, store, type Spot } from '../state';
import type { Ctx } from './context';
import type { CoreState } from './ctx';
import type { Parts } from './parts';

export function installPlace(ctx: Ctx, core: CoreState, parts: Pick<Parts, 'worlds' | 'seating'>) {
  const { player, me, net } = ctx;
  const { inOffice, plan } = parts.worlds;

  /** In the room, at its door. */
  function placeInRoom() {
    const spawn = plan().spawn;
    placeAt({ x: spawn.x, y: spawn.y, z: spawn.z, rotY: spawn.rotY });
  }

  /** Down on the street, out the back door: under the room's floor. */
  function downstairs(): boolean {
    return player.pos.y < -0.3;
  }

  /**
   * Inside the office, its back office as far as it's built out too: not out on the balcony, the
   * street or the golf course across it.
   */
  function indoors(): boolean {
    const p = player.pos;
    if (!inOffice() || p.y < -1 || p.y > WALL_HEIGHT) return false;
    const inAreas = plan().config?.indoorAreas?.some((b) => p.x >= b.minX && p.x <= b.maxX && p.z >= b.minZ && p.z <= b.maxZ);
    return (p.x > FLOOR.minX && p.x < FLOOR.maxX && p.z > FLOOR.minZ && p.z < FLOOR.maxZ) || inWing(p.x, p.z, parts.worlds.officeWing()) || !!inAreas;
  }

  /** On your feet at `at`, facing `rotY` and looking straight ahead. */
  function placeAt(at: { x: number; y: number; z: number; rotY: number }) {
    if (player.seat) parts.seating.standUp();
    player.pos.set(at.x, at.y, at.z);
    player.vy = 0;
    player.facing = at.rotY;
    player.camYaw = player.facing - Math.PI;
    player.lookPitch = -0.08;
  }

  /** Where you're standing, to come back to (see lastSpot). */
  function spotHere(): Spot | null {
    // Sitting, it's where you'd get up to.
    const at = player.standingSpot() ?? player.pos;
    if (!store.floor) return null;
    const name = store.currentFloor()?.name ?? '';
    return { floor: store.floor, name, map: plan().id, x: at.x, y: at.y, z: at.z, facing: player.facing, ...(onThrone() ? { throne: true } : {}) };
  }

  function saveSpot() {
    const s = spotHere();
    if (s) rememberSpot(s);
  }

  /** Where you come in on a map: on the throne if nobody's on it, else on your feet where the map says. */
  function placeAtSpawn() {
    const p = plan();
    const at = p.spawn;
    placeAt({ x: at.x, y: parts.worlds.groundHere(at.x, at.z, 1.5), z: at.z, rotY: at.rotY });
    sitOnThrone();
  }

  /** Up onto the map's throne, if it has one and nobody's on it. */
  function sitOnThrone() {
    const seat = plan().throne && parts.seating.freePlace(plan().throne!);
    if (!seat) return;
    if (player.seat) player.stand();
    player.sit(seat);
    me.sit(seat.hips);
    if (store.floor) net.send({ t: 'sit', seat: seat.key });
  }

  /** Sitting on the map's throne. */
  function onThrone(): boolean {
    const id = plan().throne?.id;
    return !!id && player.seat?.seatId === id;
  }

  return { placeInRoom, downstairs, indoors, placeAt, spotHere, saveSpot, placeAtSpawn, sitOnThrone, onThrone };
}
