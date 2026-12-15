/** Rooftop pool on the right: luminous tiled water, a glass safety rail and blue perimeter light. */
import * as THREE from 'three';

function box(
  group: THREE.Group, size: [number, number, number], at: [number, number, number],
  material: THREE.Material,
): void {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...at);
  mesh.receiveShadow = true;
  mesh.castShadow = material instanceof THREE.MeshStandardMaterial && !material.transparent;
  group.add(mesh);
}

/** Position is relative to the centre of the pool. */
export function buildPool(): THREE.Group {
  const pool = new THREE.Group();
  pool.name = 'neon-rooftop-pool';
  const stone = new THREE.MeshStandardMaterial({ color: 0x69748a, roughness: 0.47 });
  const liner = new THREE.MeshStandardMaterial({ color: 0x102e48, roughness: 0.28, metalness: 0.28 });
  const water = new THREE.MeshStandardMaterial({
    color: 0x168fba, roughness: 0.16, metalness: 0.45,
    emissive: 0x0275cc, emissiveIntensity: 1.45, transparent: true, opacity: 0.91,
  });
  const neon = new THREE.MeshStandardMaterial({
    color: 0x77dfff, emissive: 0x168fff, emissiveIntensity: 2.5, toneMapped: false,
  });
  const glimmer = new THREE.MeshStandardMaterial({
    color: 0xbdefff, emissive: 0x3ccaff, emissiveIntensity: 1.8, toneMapped: false,
  });
  const glass = new THREE.MeshStandardMaterial({
    color: 0x82c5e5, transparent: true, opacity: 0.18, roughness: 0.08,
    metalness: 0.08, depthWrite: false,
  });

  box(pool, [5.2, 0.16, 6.3], [0, 0.03, 0], stone);
  box(pool, [4.72, 0.06, 5.85], [0, 0.135, 0], liner);
  box(pool, [4.68, 0.038, 5.8], [0, 0.188, 0], water);
  // Break up the water into short, uneven blue highlights rather than a flat glowing block.
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 4; col++) {
      if ((row * 11 + col * 7) % 5 === 0) continue;
      const x = -1.72 + col * 1.13 + (row % 2) * 0.18;
      const z = -2.44 + row * 0.66;
      box(pool, [0.55 + (col % 2) * 0.2, 0.006, 0.024], [x, 0.215, z], glimmer);
    }
  }
  // Edge neon runs below the glass, with blue light reflected onto the water.
  for (const [size, at] of [
    [[5.2, 0.045, 0.07], [0, 0.19, -3.12]],
    [[5.2, 0.045, 0.07], [0, 0.19, 3.12]],
    [[0.07, 0.045, 6.24], [-2.57, 0.19, 0]],
    [[0.07, 0.045, 6.24], [2.57, 0.19, 0]],
  ] as const) box(pool, [...size], [...at], neon);

  // Glass enclosure along the exposed front and right sides.
  box(pool, [5.15, 0.75, 0.035], [0, 0.67, 3.16], glass);
  box(pool, [0.035, 0.75, 6.2], [2.61, 0.67, 0], glass);
  box(pool, [5.2, 0.045, 0.06], [0, 1.05, 3.16], neon);
  box(pool, [0.06, 0.045, 6.24], [2.61, 1.05, 0], neon);
  for (const [x, z] of [[-2.6, 3.16], [0, 3.16], [2.6, 3.16], [2.61, -3.12]] as const) {
    box(pool, [0.075, 1, 0.075], [x, 0.59, z], stone);
  }
  const blueLight = new THREE.PointLight(0x319eff, 8, 8, 2);
  blueLight.position.set(0, 0.6, 0);
  pool.add(blueLight);
  return pool;
}
