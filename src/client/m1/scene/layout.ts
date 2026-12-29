import * as THREE from 'three';
import { stepTo, type Body } from '../../player/collide';
import type { Collider } from '../../world/types';

export const BACK = -8.8, HALL = 4.8, DOOR = 2.65, EYE = 1.58;

export function station(index: number) {
  const side = index % 2 ? 1 : -1;
  return { side, x: side * 3.25, z: -1.9 - 2.4 * Math.floor(index / 2) };
}

export function floorPlan(count: number, connected = false): Body {
  const colliders: Collider[] = [];
  function solid(minX: number, maxX: number, minZ: number, maxZ: number) {
    colliders.push({ minX, maxX, minZ, maxZ, top: 3 });
  }
  const edgeX = connected ? 4 : 9;
  solid(-edgeX, edgeX, HALL, HALL + 1);
  solid(-4, 4, BACK - 1, BACK + 0.22);
  for (const side of [-1, 1]) {
    const edge = (a: number, b: number, start: number, end: number) =>
      solid(side < 0 ? -b : a, side < 0 ? -a : b, start, end);
    if (!connected) edge(8, 9, 0, HALL);
    edge(DOOR, edgeX, -0.16, 0.16);
    edge(3.9, 4.1, BACK, 0);
    edge(2.8, 4, BACK, BACK + 1.1);
  }
  for (let i = 0; i < count; i++) {
    const { side, x, z } = station(i);
    solid(x - 0.57, x + 0.57, z - 1.16, z + 1.16);
    const chair = x - side * 1.02;
    solid(chair - 0.4, chair + 0.4, z - 0.56, z + 0.29);
  }
  return { pos: new THREE.Vector3(), colliders, grounded: true, stepOffset: 0 };
}

export function fitCamera(camera: THREE.PerspectiveCamera, aspect: number) {
  camera.aspect = aspect;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.max(0.54, 1 / aspect)));
  camera.updateProjectionMatrix();
}

export function arrive(body: Body, camera: THREE.PerspectiveCamera, index: number) {
  if (index < 0) {
    body.pos.set(0, 0, 3.05);
    camera.position.set(0, EYE, body.pos.z);
    camera.rotation.set(0, 0, 0, 'YXZ');
  } else {
    // Look over the employee's shoulder, leaving the whole monitor in view.
    const { side, x, z } = station(index);
    body.pos.set(side * 1.39, 0, z + 1.28);
    camera.position.set(body.pos.x, EYE, body.pos.z);
    camera.lookAt(x, 1.42, z);
  }
}

export function move(body: Body, yaw: number, right: number, forward: number, distance: number) {
  const step = distance / Math.max(1, Math.hypot(right, forward));
  const dx = (right * Math.cos(yaw) - forward * Math.sin(yaw)) * step;
  const dz = (-right * Math.sin(yaw) - forward * Math.cos(yaw)) * step;
  stepTo(body, body.pos.x + dx, body.pos.z);
  stepTo(body, body.pos.x, body.pos.z + dz);
}

export function focusedDesk(camera: THREE.PerspectiveCamera, count: number, centerX = 0) {
  if (camera.position.z > 0 || Math.abs(camera.rotation.x) > 1) return -1;
  const yaw = camera.rotation.y;
  let best = 0.67, index = -1;
  for (let i = 0; i < count; i++) {
    const { x, z } = station(i);
    const dx = x + centerX - camera.position.x, dz = z - camera.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance > 3.85 || Math.abs(dz) > 2.3) continue;
    const facing = -(Math.sin(yaw) * dx + Math.cos(yaw) * dz) / distance;
    const score = facing - 0.08 * (distance - 2);
    if (score > best) {
      best = score;
      index = i;
    }
  }
  return index;
}
