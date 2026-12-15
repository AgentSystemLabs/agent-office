/**
 * The night agent office, visual only: an isometric room with glass walls, six desks with
 * monitors and agent robots, a sofa, bookshelves and plants, and a city of lit towers behind it.
 * It returns a group and does not touch the building's map (see shared/maps).
 */
import * as THREE from 'three';
import { buildBot } from './bot';
import { buildBookshelf, buildCoffeeTable, buildDesk, buildPlant, buildSofa } from './decor';

const ROOM = { w: 14, d: 10, h: 3.4 };
const BOT_COLORS = [0xb8d8ff, 0xffd6a0, 0xb8ffd6, 0xffb8c8, 0xd8b8ff, 0xfff0a0];

/** Glass walls with a thin metal frame: back and left wall, and the low front rail. */
function buildGlassWalls(): THREE.Group {
  const g = new THREE.Group();
  const glass = new THREE.MeshPhysicalMaterial({ color: 0xbfe0ff, transparent: true, opacity: 0.14, roughness: 0.05, depthWrite: false });
  const frame = new THREE.MeshStandardMaterial({ color: 0x1c2129, metalness: 0.7, roughness: 0.35 });
  const add = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    g.add(m);
  };
  add(ROOM.w, ROOM.h, 0.03, glass, 0, ROOM.h / 2, -ROOM.d / 2);
  add(0.03, ROOM.h, ROOM.d, glass, -ROOM.w / 2, ROOM.h / 2, 0);
  add(ROOM.w, 0.08, 0.08, frame, 0, ROOM.h, -ROOM.d / 2);
  add(0.08, ROOM.h, 0.08, frame, -ROOM.w / 2, ROOM.h / 2, -ROOM.d / 2);
  add(0.08, ROOM.h, 0.08, frame, ROOM.w / 2, ROOM.h / 2, -ROOM.d / 2);
  add(0.08, ROOM.h, 0.08, frame, -ROOM.w / 2, ROOM.h / 2, ROOM.d / 2);
  add(0.08, ROOM.h, 0.08, frame, ROOM.w / 2, ROOM.h / 2, ROOM.d / 2);
  // Low front rail, glass above it.
  add(ROOM.w, 1.0, 0.03, glass, 0, 1.0, ROOM.d / 2);
  add(ROOM.w, 0.06, 0.06, frame, 0, 2.0, ROOM.d / 2);
  add(ROOM.w, 0.06, 0.06, frame, 0, 0.05, ROOM.d / 2);
  return g;
}

/** Blue neon strips along the floor edge, like the reference. */
function buildNeon(): THREE.Group {
  const g = new THREE.Group();
  const blue = new THREE.MeshStandardMaterial({ color: 0x3fb6ff, emissive: 0x3fb6ff, emissiveIntensity: 2.5, toneMapped: false });
  const strip = (w: number, d: number, x: number, z: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d), blue);
    m.position.set(x, 0.1, z);
    g.add(m);
  };
  strip(ROOM.w, 0.05, 0, ROOM.d / 2 + 0.02);
  strip(0.05, ROOM.d, ROOM.w / 2 + 0.02, 0);
  return g;
}

/** The skyline behind the glass: towers with lit windows. */
function buildSkyline(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0x2a3550, roughness: 0.9 });
  const win = new THREE.MeshStandardMaterial({ color: 0xffd58a, emissive: 0xffb866, emissiveIntensity: 1.4, toneMapped: false });
  const towers: [number, number, number][] = [
    [-16, 9, -22],
    [-8, 14, -26],
    [0, 18, -24],
    [8, 12, -27],
    [16, 16, -23],
  ];
  for (const [x, h, z] of towers) {
    const t = new THREE.Mesh(new THREE.BoxGeometry(4.5, h, 4.5), body);
    t.position.set(x, h / 2, z);
    g.add(t);
    for (let row = 1; row < h - 1; row += 1.2) {
      for (let col = -1; col <= 1; col++) {
        if (Math.random() < 0.35) continue;
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.4), win);
        pane.position.set(x + col * 1.3, row, z + 2.26);
        g.add(pane);
      }
    }
  }
  return g;
}

/** Builds the agent office. Call `dispose` when it's taken down. */
export function buildAgentOffice(): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = 'agent-office';

  const floorMat = new THREE.MeshStandardMaterial({ color: 0x4a5264, roughness: 0.6, metalness: 0.05 });
  const floor = new THREE.Mesh(new THREE.BoxGeometry(ROOM.w, 0.1, ROOM.d), floorMat);
  floor.position.y = -0.05;
  floor.receiveShadow = true;
  group.add(floor, buildGlassWalls(), buildNeon(), buildSkyline());

  // Desks in two rows of three, each with a robot in its chair.
  const xs = [-4.2, 0, 4.2];
  xs.forEach((x, i) => {
    const desk = buildDesk();
    desk.position.set(x, 0, -2.2);
    group.add(desk);
    const bot = buildBot(BOT_COLORS[i]);
    bot.position.set(x, 0.5, -1.1);
    bot.rotation.y = Math.PI;
    group.add(bot);
  });
  xs.forEach((x, i) => {
    const desk = buildDesk();
    desk.position.set(x, 0, 1.8);
    desk.rotation.y = Math.PI;
    group.add(desk);
    const bot = buildBot(BOT_COLORS[3 + i]);
    bot.position.set(x, 0.5, 2.9);
    group.add(bot);
  });

  // Lounge: sofa, coffee table, shelves and plants.
  const sofa = buildSofa();
  sofa.position.set(-4.5, 0, -2.6);
  sofa.rotation.y = Math.PI / 2;
  group.add(sofa);
  const table = buildCoffeeTable();
  table.position.set(-2.4, 0, -2.6);
  group.add(table);
  const shelf = buildBookshelf();
  shelf.position.set(5.7, 0, -4.6);
  group.add(shelf);
  for (const [x, z, s] of [
    [-6.2, -4.2, 1.2],
    [6.2, 3.8, 1.1],
    [-6.2, 3.8, 0.9],
    [2.8, -4.4, 0.8],
  ] as const) {
    const p = buildPlant(s);
    p.position.set(x, 0, z);
    group.add(p);
  }

  // Warm light inside and a cool moon outside.
  const warm = new THREE.PointLight(0xffd08a, 26, 18, 1.6);
  warm.position.set(0, 2.8, 0);
  group.add(warm);
  group.add(new THREE.AmbientLight(0x6a7a9a, 1.5));
  const moon = new THREE.DirectionalLight(0xbfd4ff, 1.6);
  moon.position.set(-8, 16, 10);
  moon.castShadow = true;
  group.add(moon);

  const dispose = () => {
    group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          (m as THREE.MeshStandardMaterial).map?.dispose();
          m.dispose();
        }
      }
    });
  };
  return { group, dispose };
}
