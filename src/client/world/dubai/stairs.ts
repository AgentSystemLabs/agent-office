/** Separate lit staircase between the office and the existing mezzanine. */
import * as THREE from 'three';

export function buildStairs(height: number): THREE.Group {
  const stairs = new THREE.Group();
  stairs.name = 'amber-lit-mezzanine-stairs';
  const metal = new THREE.MeshStandardMaterial({ color: 0x2b3345, roughness: 0.52, metalness: 0.35 });
  const amber = new THREE.MeshStandardMaterial({
    color: 0xffc786, emissive: 0xff922f, emissiveIntensity: 2.3, toneMapped: false,
  });
  const count = 12;
  const treadDepth = 0.54;
  const rise = height / count;
  for (let i = 0; i < count; i++) {
    const y = rise * (i + 1);
    const z = 2.95 - i * treadDepth;
    const step = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.15, treadDepth + 0.02), metal);
    step.position.set(0, y - 0.075, z);
    step.castShadow = true;
    step.receiveShadow = true;
    stairs.add(step);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.035, 0.035), amber);
    edge.position.set(0, y + 0.015, z + treadDepth * 0.42);
    stairs.add(edge);
  }
  // Rail instead follows the slope of the steps.
  const slope = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, 7.3), amber);
  slope.rotation.x = Math.atan2(height, 6.48);
  slope.position.set(0.72, height / 2 + 0.76, -0.02);
  stairs.add(slope);
  for (const z of [2.95, -0.28, -3.3]) {
    const y = (2.95 - z) / (count * treadDepth) * height;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.9, 0.06), metal);
    post.position.set(0.72, y + 0.45, z);
    stairs.add(post);
  }
  return stairs;
}
