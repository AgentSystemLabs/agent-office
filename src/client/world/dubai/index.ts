/**
 * The Dubai night world, visual only: the penthouse, two glass meeting rooms and a skyline of towers
 * with lit windows behind it. It returns a group and does not touch the building's map (see
 * shared/maps), so it can be put up on its own, to look at.
 */
import * as THREE from 'three';
import { buildGlassRoom } from './glass-rooms';
import { buildPenthouse } from './penthouse';

/** A row of towers behind the penthouse, with a grid of lit windows on each. */
function buildSkyline(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'dubai-skyline';
  const body = new THREE.MeshStandardMaterial({ color: 0x161a21, roughness: 0.9 });
  const windowMat = new THREE.MeshStandardMaterial({ color: 0xffd58a, emissive: 0xffb866, emissiveIntensity: 1.4, toneMapped: false });
  const towers: [number, number, number][] = [
    [-22, 9, 28],
    [-14, 14, 22],
    [-6, 11, 30],
    [2, 18, 24],
    [11, 12, 26],
    [19, 16, 30],
    [27, 10, 22],
  ];
  for (const [x, h, z] of towers) {
    const tower = new THREE.Mesh(new THREE.BoxGeometry(5, h, 5), body);
    tower.position.set(x, h / 2, -z);
    g.add(tower);
    // Windows: a few rows of lit panes on the face toward the penthouse.
    for (let row = 1; row < h - 1; row += 1.2) {
      for (let col = -1; col <= 1; col++) {
        if (Math.random() < 0.35) continue;
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.45), windowMat);
        pane.position.set(x + col * 1.4, row, -z + 2.51);
        g.add(pane);
      }
    }
  }
  return g;
}

/** Builds the whole night scene. Call `dispose` when the world is taken down. */
export function buildDubaiNight(): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = 'dubai-night';
  group.add(buildPenthouse());
  group.add(buildSkyline());

  // Glass rooms beside the terrace, outside the deck.
  const roomA = buildGlassRoom(5, 3, 4);
  roomA.position.set(17, 0, -4);
  const roomB = buildGlassRoom(5, 3, 4);
  roomB.position.set(17, 0, 4);
  group.add(roomA, roomB);

  // Simple night light so the scene is readable without a sky.
  group.add(new THREE.AmbientLight(0x3a4a66, 0.6));
  const moon = new THREE.DirectionalLight(0xbfd4ff, 0.9);
  moon.position.set(-10, 18, 12);
  moon.castShadow = true;
  group.add(moon);

  const dispose = () => {
    group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          const map = (m as THREE.MeshStandardMaterial).map;
          map?.dispose();
          m.dispose();
        }
      }
    });
  };
  return { group, dispose };
}
