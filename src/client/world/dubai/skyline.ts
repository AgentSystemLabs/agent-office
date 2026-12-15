/** Night-time Dubai-inspired skyline: procedural towers with deterministic glowing windows. */
import * as THREE from 'three';

const night = new THREE.MeshStandardMaterial({ color: 0x101c38, roughness: 0.78, metalness: 0.2 });
const darkGlass = new THREE.MeshStandardMaterial({ color: 0x1c3157, roughness: 0.24, metalness: 0.5 });
const amber = new THREE.MeshStandardMaterial({ color: 0xffbb6c, emissive: 0xff9e52, emissiveIntensity: 2.4, toneMapped: false });
const azure = new THREE.MeshStandardMaterial({ color: 0x429bff, emissive: 0x1c7dff, emissiveIntensity: 2.3, toneMapped: false });

function tower(
  group: THREE.Group, x: number, z: number, width: number, depth: number,
  height: number, seed: number,
): void {
  const shell = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), seed % 2 ? night : darkGlass);
  shell.position.set(x, height / 2 - 2, z);
  group.add(shell);

  // Batched window geometry avoids spawning thousands of independent draw calls.
  const windowGeometry = new THREE.BoxGeometry(0.32, 0.37, 0.015);
  const cols = Math.max(2, Math.floor((width - 0.35) / 0.63));
  const rows = Math.max(3, Math.floor((height - 1.5) / 0.67));
  const lit: THREE.Matrix4[] = [];
  const cool: THREE.Matrix4[] = [];
  const matrix = new THREE.Matrix4();
  const location = new THREE.Vector3();
  const scale = new THREE.Vector3(1, 1, 1);
  const rotation = new THREE.Quaternion();
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const n = ((seed * 71 + row * 29 + col * 47) * 37) % 101;
      if (n < 29) continue;
      location.set(x - width / 2 + (col + 0.5) * width / cols, -1.3 + (row + 1) * height / (rows + 1), z + depth / 2 + 0.012);
      matrix.compose(location, rotation, scale);
      (n < 72 ? lit : cool).push(matrix.clone());
    }
  }
  for (const [instances, material] of [[lit, amber], [cool, azure]] as const) {
    if (!instances.length) continue;
    const mesh = new THREE.InstancedMesh(windowGeometry, material, instances.length);
    instances.forEach((item, i) => mesh.setMatrixAt(i, item));
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  }
  if (height > 17) {
    const aerial = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.08, 3.2, 4), azure);
    aerial.position.set(x, height - 0.35, z);
    group.add(aerial);
  }
}

/** The backdrop sits outside the office; no map collisions or player behavior. */
export function buildSkyline(): THREE.Group {
  const city = new THREE.Group();
  city.name = 'dubai-skyline';
  const towers: [number, number, number, number, number, number][] = [
    [-33, -35, 4.4, 3.3, 19, 1], [-27, -28, 3.1, 3.5, 27, 2],
    [-21, -33, 5.2, 4.2, 16, 3], [-15, -29, 3.2, 3.2, 31, 4],
    [-9, -38, 5.4, 4.0, 22, 5], [-3, -30, 4.6, 4.0, 17, 6],
    [4, -37, 3.6, 3.5, 37, 7], [10, -29, 5.2, 4.4, 22, 8],
    [17, -34, 4.4, 4.2, 29, 9], [24, -29, 4.8, 3.0, 18, 10],
    [31, -37, 3.5, 4.1, 33, 11], [38, -33, 5.2, 4.7, 23, 12],
  ];
  for (const [x, z, width, depth, height, seed] of towers) {
    tower(city, x, z, width, depth, height, seed);
  }
  // Iconic tapered silhouette, entirely built from original geometry.
  const needle = new THREE.Group();
  for (const [radius, height, y] of [[2.0, 13, 4.5], [1.4, 10, 16], [0.85, 9, 25], [0.3, 8, 33]] as const) {
    const tier = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.65, radius, height, 8), night);
    tier.position.y = y;
    needle.add(tier);
  }
  const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.2, 8, 6), azure);
  spire.position.y = 41;
  needle.add(spire);
  needle.position.set(46, -2, -42);
  city.add(needle);
  return city;
}
