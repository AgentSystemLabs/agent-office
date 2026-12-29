import * as THREE from 'three';
import { arrive, EYE, floorPlan, focusedDesk, HALL, move } from '../m1/scene/layout';

export const WIDTH = 8;

function walls(count: number, desks: number) {
  const segment = floorPlan(desks, true).colliders;
  const colliders = [];
  for (let i = 0; i < count; i++) {
    const x = i * WIDTH;
    for (const c of segment) colliders.push({ ...c, minX: x + c.minX, maxX: x + c.maxX });
  }
  for (const minX of [-WIDTH / 2 - 1, WIDTH * (count - 0.5)]) {
    colliders.push({ minX, maxX: minX + 1, minZ: 0, maxZ: HALL, top: 3.2 });
  }
  return colliders;
}

export function hallNavigation(camera: THREE.PerspectiveCamera, desks: number) {
  const body = floorPlan(desks, true);
  let ids: string[] = [];
  let current = -1;
  const nearest = () => Math.floor(body.pos.x / WIDTH + 0.5);

  function goTo(desk: number) {
    if (current < 0 || desk < -1 || desk >= desks) return;
    if (desk === -1) {
      // Frame the next doorway while keeping the forward ray inside this entrance.
      const side = current > 0 && current === ids.length - 1 ? -1 : 1;
      body.pos.set(-side * 2.28, 0, HALL - 0.45);
      camera.rotation.set(0, -side * 0.515, 0, 'YXZ');
    } else {
      arrive(body, camera, desk);
    }
    body.pos.x += current * WIDTH;
    camera.position.set(body.pos.x, EYE, body.pos.z);
  }

  return {
    body, goTo, nearest,
    focus: () => focusedDesk(camera, desks, current * WIDTH),
    sync(next: string[], id: string) {
      const changed = ids[current] !== id;
      const old = nearest();
      const anchor = next.indexOf(ids[old]);
      if (next.length !== ids.length) body.colliders = walls(next.length, desks);
      ids = next;
      current = ids.indexOf(id);
      if (changed) goTo(-1);
      else {
        // Keep the player beside the same doorway when earlier projects disappear.
        const index = anchor < 0 ? Math.min(old, ids.length - 1) : anchor;
        body.pos.x += WIDTH * (index - old);
        camera.position.x = body.pos.x;
      }
      return changed;
    },
    walk(right: number, forward: number, distance: number) {
      move(body, camera.rotation.y, right, forward, distance);
      camera.position.set(body.pos.x, EYE, body.pos.z);
      const index = nearest();
      if (body.pos.z >= 0 || current === index) return;
      current = index;
      return ids[index];
    },
  };
}
