import * as THREE from 'three';
import { FLOOR, SLAB, WALL_HEIGHT, WALL_T } from '../../shared/layout';
import type { MapPlan } from '../../shared/maps';
import type { Collider } from './types';
import type { Fixture } from './office/fixture';
import { mesh, toon } from './toon';

// The room's floor, the slab under it, and the ceiling over it: one room, one floor, at a time.

interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** A flat surface the size of `rect`: facing up (`flip` -1) or down (`flip` 1), with uvs spanning it once. */
function surface(outline: [number, number][], flip: 1 | -1): THREE.BufferGeometry {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, flip * z)));
  const geo = new THREE.ShapeGeometry(shape, 24);
  geo.rotateX(flip * (Math.PI / 2));
  return geo;
}

function rectOutline(r: Rect): [number, number][] {
  return [
    [r.minX, r.minZ],
    [r.maxX, r.minZ],
    [r.maxX, r.maxZ],
    [r.minX, r.maxZ],
  ];
}

/** Ceiling tiles: a light grid, one tile per repeat. */
function tileTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fbf7ef';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#e3dccf';
  g.fillRect(0, 0, 128, 5);
  g.fillRect(0, 0, 5, 128);
  // A few speckles, like the mineral fibre in real tiles.
  g.fillStyle = '#efe8dc';
  for (let i = 0; i < 40; i++) g.fillRect(8 + ((i * 53) % 116), 8 + ((i * 97) % 116), 3, 2);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1 / 1.2, 1 / 1.2);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export interface Stack {
  group: THREE.Group;
  /** The ceiling's tiles, for the back office's ceiling to match (its uvs are meters, like a ShapeGeometry's). */
  ceiling: THREE.Material;
  /** Paints the floor its project's way. */
  set?(plan?: MapPlan): void;
}

/**
 * The floor you walk on (planks from `planks`), the slab under it, and the ceiling over it.
 */
export function buildStack(colliders: Collider[], planks: THREE.Material): Stack {
  const group = new THREE.Group();
  const B = { minX: FLOOR.minX - WALL_T, maxX: FLOOR.maxX + WALL_T, minZ: FLOOR.minZ - WALL_T, maxZ: FLOOR.maxZ + WALL_T };
  const concrete = toon('#d3d6dd');
  const band = toon('#e8a87c');
  // Big flat surfaces get no cartoon outline, as the floor never has.
  planks.userData.outlineParameters = { visible: false };
  const tiles = toon('#ffffff').clone();
  tiles.userData.outlineParameters = { visible: false };
  tiles.map = tileTexture();
  // Lit from below by the room's lamps, not left in the shade the sun would give it.
  tiles.emissive = new THREE.Color('#6a655d');
  tiles.emissiveMap = tiles.map;
  const ceilingMat = tiles;

  // The floor: planks.
  const floor = mesh(surface(rectOutline(FLOOR), -1), planks);
  floor.receiveShadow = true;
  group.add(floor);

  // The slab under it (the street's ceiling from below): concrete underneath, a peach band outside.
  const slabShape = new THREE.Shape(rectOutline(B).map(([x, z]) => new THREE.Vector2(x, -z)));
  const slabGeo = new THREE.ExtrudeGeometry(slabShape, { depth: SLAB - 0.01, bevelEnabled: false, curveSegments: 24 }).rotateX(-Math.PI / 2).translate(0, -SLAB, 0);
  // Its top and bottom are concrete (group 0); its edges are the band.
  const slab = mesh(slabGeo, concrete);
  slab.material = [concrete, band];
  group.add(slab);

  // You can walk over all of it: it's the room's floor.
  colliders.push({ ...B, bottom: -SLAB, top: 0 });

  // The ceiling: tiles, WALL_HEIGHT up.
  const ceiling = mesh(surface(rectOutline(FLOOR), 1), ceilingMat, 0, WALL_HEIGHT, 0, false);
  ceiling.receiveShadow = false;
  group.add(ceiling);
  colliders.push({ ...FLOOR, bottom: WALL_HEIGHT, top: WALL_HEIGHT + SLAB });

  return { group, ceiling: ceilingMat };
}

declare module './types' {
  interface OfficeHandles {
    /** The ceiling, the floor and the slab under it. */
    stack: Stack;
  }
}

/** The office floor's floor and ceiling. */
export const stack: Fixture<'stack'> = (site) => {
  const built = buildStack(site.colliders, site.planks);
  site.wall('west', FLOOR.minX + 0.6, WALL_HEIGHT / 2, 2.4, WALL_HEIGHT);
  return { group: built.group, handle: { stack: built } };
};
