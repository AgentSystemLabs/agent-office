import { DESK_SIZE, FLOOR, KIOSK, MEETING_ROOM, MEETING_TABLE, WING, deskBuilt, wingMinZ, type DeskDef } from '../../../shared/layout';
import type { MapPlan } from '../../../shared/maps';

type Bounds = MapPlan['bounds'];

export interface Box {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  color: string;
  angle: number;
}

const oak = '#b98965';
const fabric = '#526b72';
const iron = '#263d49';
const stone = '#e1e8e7';
const mat = '#b8c9c9';

/** Seats use the active map's coordinates, including wings where that map places its extra desks. */
export function overviewSeats(plan: MapPlan, wing: number) {
  return plan.desks.filter((desk) => deskBuilt(desk, wing));
}

export function overviewBounds(plan: MapPlan, wing: number): Bounds {
  return { ...plan.bounds, minZ: plan.style === 'office' ? wingMinZ(wing) : plan.bounds.minZ };
}

/** A cutaway of the occupied level. Upper storeys, skies and decorations stay out of the way. */
export function floorBoxes(plan: MapPlan, wing: number, occupied: ReadonlySet<string>): Box[] {
  const boxes: Box[] = [];
  const add = (x: number, y: number, z: number, width: number, height: number, depth: number, color: string, angle = 0) =>
    boxes.push({ x, y, z, width, height, depth, color, angle });

  function slab(bounds: Bounds) {
    const x = (bounds.minX + bounds.maxX) / 2;
    const z = (bounds.minZ + bounds.maxZ) / 2;
    const w = bounds.maxX - bounds.minX;
    const d = bounds.maxZ - bounds.minZ;
    add(x, -0.36, z, w, 0.72, d, stone);
    add(x, -0.77, z, w + 0.15, 0.12, d + 0.15, iron);
  }
  function wall(x: number, z: number, width: number, depth: number, height = 0.58) {
    add(x, height / 2, z, width, height, depth, '#8da8ac');
  }
  function at(desk: DeskDef, dx: number, y: number, dz: number, width: number, height: number, depth: number, color: string) {
    const c = Math.cos(desk.rotY);
    const s = Math.sin(desk.rotY);
    add(desk.x + dx * c + dz * s, y, desk.z + dz * c - dx * s, width, height, depth, color, desk.rotY);
  }
  function chair(desk: DeskDef, z: number) {
    at(desk, 0, 0.24, z, 0.45, 0.48, 0.45, iron);
    at(desk, 0, 0.49, z, 0.64, 0.13, 0.63, fabric);
    at(desk, 0, 0.67, z + 0.26, 0.62, 0.35, 0.16, fabric);
  }
  function console(desk: DeskDef) {
    at(desk, 0, 0.38, 0, DESK_SIZE.width * 0.8, 0.76, DESK_SIZE.depth * 0.73, iron);
    at(desk, 0, 0.76, 0, DESK_SIZE.width * 0.96, 0.14, DESK_SIZE.depth * 0.95, oak);
    at(desk, 0, 0.94, -0.15, 0.9, 0.27, 0.12, iron);
    at(desk, 0, 0.85, 0.21, 0.58, 0.045, 0.22, stone);
    chair(desk, 1);
  }

  const b = plan.bounds;
  slab(b);
  const w = b.maxX - b.minX;
  const d = b.maxZ - b.minZ;
  const x = (b.minX + b.maxX) / 2;
  const z = (b.minZ + b.maxZ) / 2;
  const expanded = plan.style === 'office' && wing > 0;
  if (expanded) {
    const north = wingMinZ(wing);
    slab({ minX: WING.minX, maxX: WING.maxX, minZ: north, maxZ: FLOOR.minZ });
    wall((b.minX + WING.minX) / 2, b.minZ, WING.minX - b.minX, 0.2, 1.08);
    wall((WING.minX + WING.maxX) / 2, north, WING.maxX - WING.minX, 0.2);
    for (const side of [WING.minX, WING.maxX]) wall(side, (b.minZ + north) / 2, 0.2, b.minZ - north);
  } else {
    wall(x, b.minZ, w, 0.2, 1.08);
  }
  wall(b.minX, z, 0.2, d, 0.91);
  wall(b.maxX, z, 0.18, d, 0.27);
  wall(x, b.maxZ, w, 0.18, 0.27);

  if (plan.style === 'office') {
    // Spatial cues from the regular office, simplified to keep the plan legible at a distance.
    for (const cx of [-10.5, -1.5]) {
      for (const cz of [-4, 4]) add(cx, 0.016, cz, 5.65, 0.032, 4.85, mat);
    }
    const loungeX = 11.2;
    add(loungeX, 0.018, 0, 10, 0.036, 10, '#c5d4d3');
    for (const side of [-1, 1]) {
      add(loungeX, 0.27, side * 3.1, 4.6, 0.54, 1.15, fabric);
      add(loungeX, 0.61, side * 3.55, 4.6, 0.45, 0.24, fabric);
      add(16.1, 0.25, side * 6.7, 0.7, 0.5, 0.7, iron);
      add(16.1, 0.88, side * 6.7, 0.92, 1, 0.92, '#638374');
    }
    add(loungeX, 0.24, 0, 2.6, 0.48, 1.25, oak);
    const roomW = MEETING_ROOM.maxX - MEETING_ROOM.minX;
    const roomD = MEETING_ROOM.maxZ - MEETING_ROOM.minZ;
    const roomX = (MEETING_ROOM.minX + MEETING_ROOM.maxX) / 2;
    const roomZ = (MEETING_ROOM.minZ + MEETING_ROOM.maxZ) / 2;
    add(roomX, 0.016, roomZ, roomW, 0.032, roomD, '#c3d3d8');
    wall(MEETING_ROOM.minX, roomZ, 0.14, roomD, 0.66);
    wall(roomX, MEETING_ROOM.minZ, roomW, 0.14, 0.51);
    add(MEETING_TABLE.x, 0.36, MEETING_TABLE.z, MEETING_TABLE.width * 0.82, 0.72, MEETING_TABLE.depth * 0.68, iron);
    add(MEETING_TABLE.x, 0.76, MEETING_TABLE.z, MEETING_TABLE.width, 0.13, MEETING_TABLE.depth, oak);
  } else if (plan.council) {
    const { x, z, rotY } = plan.council;
    add(x, 0.4, z, 4.15, 0.8, 1.7, oak, rotY);
  }
  for (const desk of overviewSeats(plan, wing)) console(desk);
  for (const desk of plan.stations) at(desk, 0, KIOSK.height / 2, 0, 1.45, KIOSK.height, 0.75, oak);
  for (const desk of plan.meeting) chair(desk, 0.8);
  for (const seat of plan.overflow) {
    if (occupied.has(seat.id)) at(seat, 0, 0.24, 0, 0.8, 0.48, 0.8, fabric);
  }
  return boxes;
}
