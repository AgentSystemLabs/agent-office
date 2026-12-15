/** Custom L-shaped sofa and warm lounge furniture, sculpted from simple meshes. */
import * as THREE from 'three';
import { buildCoffeeTable, buildPlant } from './decor';

function block(
  group: THREE.Group, size: [number, number, number], at: [number, number, number],
  mat: THREE.Material,
): void {
  const m = new THREE.Mesh(new THREE.BoxGeometry(...size), mat);
  m.position.set(...at);
  m.castShadow = true;
  m.receiveShadow = true;
  group.add(m);
}

/** Cozy lounge, centred on the origin for easy placement within the office. */
export function buildLounge(): THREE.Group {
  const lounge = new THREE.Group();
  lounge.name = 'terrace-lounge';
  const fabric = new THREE.MeshStandardMaterial({ color: 0x9ca4b5, roughness: 0.91 });
  const cushion = new THREE.MeshStandardMaterial({ color: 0xd4d7dc, roughness: 0.93 });
  const throwBlue = new THREE.MeshStandardMaterial({ color: 0x40698d, roughness: 0.92 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x49382c, roughness: 0.56 });
  const rug = new THREE.MeshStandardMaterial({ color: 0x343f59, roughness: 0.96 });
  const gold = new THREE.MeshStandardMaterial({
    color: 0xffbf75, emissive: 0xff8a3a, emissiveIntensity: 1.05, toneMapped: false,
  });
  block(lounge, [5.6, 0.035, 3.7], [0, 0.035, 0.55], rug);
  for (const z of [-1.09, 2.2]) block(lounge, [5.45, 0.01, 0.025], [0, 0.06, z], wood);
  // Three-seat main couch and the left-side chaise create an L silhouette.
  block(lounge, [4.6, 0.4, 1.05], [0, 0.36, -0.65], fabric);
  block(lounge, [4.7, 0.78, 0.22], [0, 0.65, -1.15], fabric);
  block(lounge, [1.25, 0.4, 2.52], [-1.72, 0.36, 0.1], fabric);
  block(lounge, [0.22, 0.62, 2.3], [-2.3, 0.57, -0.03], fabric);
  for (const x of [-1.28, 0, 1.28]) {
    block(lounge, [1.1, 0.17, 0.91], [x, 0.63, -0.53], cushion);
    block(lounge, [0.94, 0.38, 0.18], [x, 0.79, -0.97], cushion);
  }
  block(lounge, [1.03, 0.17, 1.32], [-1.7, 0.63, 0.66], cushion);
  block(lounge, [0.42, 0.34, 0.16], [-1.8, 0.9, -0.96], throwBlue);
  block(lounge, [0.42, 0.34, 0.16], [1.62, 0.9, -0.96], throwBlue);
  const table = buildCoffeeTable();
  table.scale.set(1.5, 1, 1.7);
  table.position.set(0.55, 0, 1.04);
  lounge.add(table);
  block(lounge, [0.22, 0.1, 0.2], [0.45, 0.58, 1.04], gold);

  // Architectural planter boxes, not fragile flower pots.
  const planters = [[-3.05, -0.85, 1.55], [3.0, -1.05, 1.55], [-3, 2.35, 1.3]] as const;
  for (const [x, z, size] of planters) {
    block(lounge, [0.66, 0.55, 0.66], [x, 0.29, z], wood);
    const plant = buildPlant(size);
    plant.position.set(x, 0.57, z);
    lounge.add(plant);
  }
  const lamp = new THREE.PointLight(0xffb36c, 4.5, 5, 2);
  lamp.position.set(0.4, 2.7, 0.1);
  lounge.add(lamp);
  return lounge;
}
