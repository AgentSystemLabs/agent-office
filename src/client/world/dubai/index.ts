/**
 * The Dubai-style night office, purely visual: a two-storey glass penthouse,
 * glowing pool, pixel agents, rooftop lounge and high-rise skyline.
 *
 * This group does not edit floor plans, player camera, or input/interaction logic.
 */
import * as THREE from 'three';
import { buildBot } from './bot';
import { buildBookshelf, buildDesk, buildPlant } from './decor';
import { buildLounge } from './lounge';
import { buildPool } from './pool';
import { buildSkyline } from './skyline';
import { buildStairs } from './stairs';
import { buildStatusBoard } from './status-board';

const ROOM = { w: 24, d: 14, h: 8.3 };
const COLORS = [0x70b8ff, 0xffbe6a, 0x9fffc8, 0xf49af5, 0xff8399, 0x9fd5ff, 0xffdf6e, 0xb9aaff];

function block(
  group: THREE.Group, size: [number, number, number], position: [number, number, number],
  material: THREE.Material,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...position);
  mesh.castShadow = !(material instanceof THREE.MeshStandardMaterial && material.transparent);
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function buildArchitecture(): THREE.Group {
  const building = new THREE.Group();
  building.name = 'glass-penthouse';
  const concrete = new THREE.MeshStandardMaterial({ color: 0x465063, roughness: 0.64 });
  const stone = new THREE.MeshStandardMaterial({ color: 0x69748a, roughness: 0.43, metalness: 0.12 });
  const frame = new THREE.MeshStandardMaterial({ color: 0x172331, metalness: 0.8, roughness: 0.28 });
  const glass = new THREE.MeshStandardMaterial({
    color: 0xb1ddf5, transparent: true, opacity: 0.13,
    metalness: 0.15, roughness: 0.08, depthWrite: false,
  });
  const blue = new THREE.MeshStandardMaterial({
    color: 0x80dbff, emissive: 0x168aff, emissiveIntensity: 2.4, toneMapped: false,
  });
  const amber = new THREE.MeshStandardMaterial({
    color: 0xffcc83, emissive: 0xff8a34, emissiveIntensity: 1.85, toneMapped: false,
  });

  block(building, [ROOM.w + 0.3, 0.45, ROOM.d + 0.3], [0, -0.25, 0], concrete);
  block(building, [ROOM.w, 0.08, ROOM.d], [0, -0.015, 0], stone);

  // Transparent outer facade on the back and both sides; a low front guard.
  block(building, [ROOM.w, ROOM.h, 0.035], [0, ROOM.h / 2, -7], glass);
  block(building, [0.035, ROOM.h, ROOM.d], [-12, ROOM.h / 2, 0], glass);
  block(building, [0.035, ROOM.h, ROOM.d], [12, ROOM.h / 2, 0], glass);
  block(building, [ROOM.w, 0.94, 0.035], [0, 0.69, 7], glass);
  for (const x of [-12, -6, 0, 6, 12]) {
    block(building, [0.075, ROOM.h, 0.075], [x, ROOM.h / 2, -7], frame);
    block(building, [0.075, 1.25, 0.075], [x, 0.67, 7], frame);
  }
  for (const z of [-7, 0, 7]) {
    block(building, [0.075, ROOM.h, 0.075], [-12, ROOM.h / 2, z], frame);
    block(building, [0.075, ROOM.h, 0.075], [12, ROOM.h / 2, z], frame);
  }
  for (const y of [0.12, 4.2, ROOM.h]) {
    block(building, [ROOM.w, 0.075, 0.085], [0, y, -7], frame);
    block(building, [0.085, 0.075, ROOM.d], [-12, y, 0], frame);
  }
  block(building, [ROOM.w, 0.08, 0.07], [0, 1.17, 7], frame);

  // Thin strips catch the floor's contours in blue, while the rooms glow amber.
  block(building, [ROOM.w + 0.3, 0.045, 0.065], [0, 0.06, 7.15], blue);
  block(building, [0.065, 0.045, ROOM.d], [12.15, 0.06, 0], blue);
  block(building, [ROOM.w, 0.03, 0.05], [0, 4.2, -6.96], amber);
  return building;
}

function buildMezzanine(): THREE.Group {
  const upper = new THREE.Group();
  upper.name = 'mezzanine-office';
  const height = 4.2;
  const deck = new THREE.MeshStandardMaterial({ color: 0x384658, roughness: 0.55, metalness: 0.11 });
  const frame = new THREE.MeshStandardMaterial({ color: 0x202837, metalness: 0.6, roughness: 0.4 });
  const glass = new THREE.MeshStandardMaterial({
    color: 0xc3eaff, transparent: true, opacity: 0.18, roughness: 0.09, depthWrite: false,
  });
  const warm = new THREE.MeshStandardMaterial({
    color: 0xffb775, emissive: 0xff862b, emissiveIntensity: 2.2, toneMapped: false,
  });

  // Raised workroom occupies the back-left area, preserving the ground-floor desks.
  block(upper, [8.8, 0.22, 4], [-6, height - 0.11, -4.7], deck);
  block(upper, [8.8, 0.04, 0.065], [-6, height + 0.04, -2.69], warm);
  block(upper, [8.8, 1.15, 0.035], [-6, height + 0.64, -2.7], glass);
  block(upper, [0.035, 1.15, 4], [-1.6, height + 0.64, -4.7], glass);
  block(upper, [8.8, 0.065, 0.055], [-6, height + 1.23, -2.7], frame);
  block(upper, [0.06, 1.15, 0.06], [-1.6, height + 0.63, -2.7], frame);
  block(upper, [0.06, 1.15, 0.06], [-10.4, height + 0.63, -2.7], frame);

  for (const [i, x] of [-7.8, -4.6].entries()) {
    const desk = buildDesk();
    desk.position.set(x, height + 0.03, -5.15);
    upper.add(desk);
    const agent = buildBot(COLORS[i + 5]);
    agent.position.set(x, height, -4.1);
    agent.rotation.y = Math.PI;
    upper.add(agent);
  }
  const pot = buildPlant(1.1);
  pot.position.set(-2.1, height, -6.05);
  upper.add(pot);
  const lighting = new THREE.PointLight(0xffb572, 13, 9, 2);
  lighting.position.set(-6.0, 6.9, -4.6);
  upper.add(lighting);
  return upper;
}

/** Create the office as a disposable Three.js group without affecting the game's camera. */
export function buildAgentOffice(): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = 'agent-office';
  group.add(buildSkyline(), buildArchitecture(), buildMezzanine());

  const pool = buildPool();
  pool.position.set(8.2, 0, 2.05);
  group.add(pool);

  const stairs = buildStairs(4.2);
  stairs.position.set(-9.7, 0, 0);
  group.add(stairs);

  const lounge = buildLounge();
  lounge.position.set(-6.6, 0, 3.8);
  group.add(lounge);

  const board = buildStatusBoard();
  board.position.set(3.65, 2.85, -6.78);
  group.add(board);

  for (const [i, x] of [-2.4, 0.6, 3.6].entries()) {
    for (const [j, z] of [-3.75, 0.35].entries()) {
      const desk = buildDesk();
      desk.position.set(x, 0, z);
      group.add(desk);
      const agent = buildBot(COLORS[(i + 3 * j) % COLORS.length]);
      agent.position.set(x, 0, z + 1.05);
      agent.rotation.y = Math.PI;
      group.add(agent);
    }
  }
  // A welcoming agent standing by the terrace instead of seated at a monitor.
  const greeter = buildBot(0xffb974);
  greeter.position.set(4.25, 0, 4.45);
  greeter.rotation.y = -Math.PI / 5;
  group.add(greeter);

  const shelf = buildBookshelf();
  shelf.position.set(10.8, 0, -6.35);
  shelf.rotation.y = -Math.PI / 2;
  group.add(shelf);
  for (const [x, z, scale] of [[-11.2, -5.9, 1.6], [5.35, 5.9, 1.5], [11.4, -5.7, 1.65]] as const) {
    const plant = buildPlant(scale);
    plant.position.set(x, 0, z);
    group.add(plant);
  }

  const ambient = new THREE.AmbientLight(0x456eb2, 0.85);
  const outside = new THREE.DirectionalLight(0x7eb9ff, 1.6);
  outside.position.set(-8, 18, 13);
  outside.castShadow = true;
  const deskLight = new THREE.PointLight(0xffbd82, 19, 15, 2);
  deskLight.position.set(0.8, 3.8, -1.0);
  const foyerLight = new THREE.PointLight(0xffb779, 11, 12, 2);
  foyerLight.position.set(-6.0, 4.1, 2.3);
  group.add(ambient, outside, deskLight, foyerLight);

  const dispose = () => {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      geometries.add(object.geometry);
      const mats = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of mats) {
        materials.add(material);
        const standard = material as THREE.MeshStandardMaterial;
        if (standard.map) textures.add(standard.map);
        if (standard.emissiveMap) textures.add(standard.emissiveMap);
      }
    });
    textures.forEach((texture) => texture.dispose());
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
  };
  return { group, dispose };
}
