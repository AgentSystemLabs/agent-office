import * as THREE from 'three';
import { illuminate, type Desk } from '../m1/room';
import { hands } from '../m1/scene/hands';
import { BACK, fitCamera, HALL } from '../m1/scene/layout';
import { block } from '../m1/scene/parts';
import { workstation } from '../m1/scene/seats';
import { board, shell } from '../m1/scene/shell';
import { loadModel } from '../world/models';
import { plant } from '../world/office/props';
import { lit } from '../world/station/kit';
import { mergeByMaterial } from '../world/toon';
import { hallNavigation, WIDTH } from './hall-layout';

type HallRoom = { id: string; name: string; desks: Desk[] };

function endWall(scene: THREE.Scene) {
  const pieces = new THREE.Group();
  block(pieces, '#213961', 0.1, 3.2, HALL, 0, 1.6, HALL / 2);
  block(pieces, '#5d789e', 0.17, 2.95, 3, 0, 1.57, HALL / 2);
  for (const side of [-1, 1]) {
    block(pieces, lit('#f7fcff'), 0.19, 2.7, 0.065, 0, 1.55, HALL / 2 + side * 1.3);
  }
  const wall = mergeByMaterial(pieces);
  scene.add(wall);
  return wall;
}

function entrance(scene: THREE.Scene, room: HallRoom) {
  const root = new THREE.Scene();
  const sign = shell(root, room.name, room.desks.length, true);
  scene.add(root);
  // Continuous lane markings with an opening at every threshold.
  const lines = new THREE.Group();
  for (const side of [-1, 1]) {
    block(lines, '#d9f1ff', 2.6, 0.005, 0.04, 2.7 * side, 0, 1.05);
    block(lines, '#d9f1ff', 0.04, 0.005, 0.83, 1.42 * side, 0, 0.63);
    block(lines, lit('#ff948c'), 0.62, 0.006, 0.08, 0.27 * side, 0, 0.72).rotation.y = -side * 0.46;
  }
  root.add(mergeByMaterial(lines));
  let id = '01', name = room.name;
  return {
    root,
    show(next: HallRoom, x: number) {
      root.position.x = x;
      root.visible = true;
      if (next.id !== id || next.name !== name) sign(next.name, next.id);
      ({ id, name } = next);
    },
  };
}

function interior(scene: THREE.Scene, room: HallRoom, template?: THREE.Group) {
  const root = new THREE.Scene();
  const desks = room.desks.slice();
  const fixtures = new THREE.Group();
  const seats = desks.map((desk, i) => workstation(root, fixtures, i, desk));
  const redraw = board(root, room.name, desks);
  const furniture = template?.clone() ?? mergeByMaterial(fixtures);
  root.add(furniture);
  scene.add(root);
  let dirty = true;
  function refresh(i: number) {
    if (!seats[i]) return;
    dirty = true;
    desks[i] = room.desks[i];
    seats[i].screen.image = desks[i].screen;
    seats[i].screen.needsUpdate = true;
  }
  return {
    root, furniture, refresh,
    show(next: HallRoom, x: number) {
      root.position.x = x;
      root.visible = true;
      if (next.id !== room.id || next.name !== room.name) dirty = true;
      room = next;
      seats.forEach((_, i) => refresh(i));
    },
    animate(time: number) {
      for (const [i, seat] of seats.entries()) if (seat.animate(time, desks[i])) dirty = true;
      if (dirty) redraw(room.name, room.id);
      dirty = false;
    },
  };
}

export function createHall(canvas: HTMLCanvasElement, project: string, desks: Desk[]) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.autoClear = false;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setClearColor('#abc6e6');
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog('#abc6e6', 10, WIDTH * 2);
  const camera = new THREE.PerspectiveCamera(55, 1, 0.045, 24);
  const nav = hallNavigation(camera, desks.length);
  const lights = new THREE.Scene();
  const key = illuminate(lights);
  scene.add(lights);
  const gloves = hands();
  const controller = new AbortController();
  const { signal } = controller;
  const keys = new Set<string>();
  let active = false, dragging = false, time = 0, stride = 0;
  function release() {
    keys.clear();
    dragging = false;
  }
  function resize() {
    const w = canvas.clientWidth || window.innerWidth, h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    fitCamera(camera, w / h);
  }
  resize();
  window.addEventListener('resize', resize, { signal });
  window.addEventListener('blur', release, { signal });
  window.addEventListener('keydown', event => {
    if (!active || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (event.target instanceof HTMLElement && event.target.closest('input,select,textarea,[contenteditable],dialog')) return;
    keys.add(event.code);
  }, { signal });
  window.addEventListener('keyup', e => keys.delete(e.code), { signal });
  canvas.addEventListener('mousedown', e => { dragging = active && e.button === 0; }, { signal });
  window.addEventListener('mouseup', () => { dragging = false; }, { signal });
  document.addEventListener('mousemove', event => {
    if (!active || (document.pointerLockElement !== canvas && !(dragging && (event.buttons & 1)))) return;
    camera.rotation.y -= event.movementX * 0.0024;
    camera.rotation.x = THREE.MathUtils.clamp(camera.rotation.x - event.movementY * 0.0024, -1.38, 1.38);
  }, { signal });

  const left = endWall(scene), right = endWall(scene);
  left.position.x = -WIDTH / 2;
  const doors = new Map<number, ReturnType<typeof entrance>>();
  const offices = new Map<number, ReturnType<typeof interior>>();
  let plants: THREE.Group | undefined;
  void loadModel('plants').then(() => {
    if (signal.aborted) return;
    const group = new THREE.Group();
    for (const side of [-1, 1]) {
      const p = plant(side < 0 ? 'monstera' : 'snake_plant', 1.04);
      p.position.set(side * 3.26, 0, BACK + 0.61);
      group.add(p);
    }
    plants = mergeByMaterial(group);
    for (const office of offices.values()) office.root.add(plants.clone());
    renderer.shadowMap.needsUpdate = true;
  }).catch(error => console.warn('plants.glb', error));

  let rooms: HallRoom[] = [];
  let selected = 0, near = -1;
  let onWalk: (id: string) => void;
  // Recycle scenery as the player crosses a bay. Only three interiors ever need live screens.
  function populate() {
    const center = nav.nearest();
    if (near !== center) renderer.shadowMap.needsUpdate = true;
    near = center;
    lights.position.x = center * WIDTH;
    right.position.x = (rooms.length - 0.5) * WIDTH;
    for (const entry of doors.values()) entry.root.visible = false;
    for (const office of offices.values()) office.root.visible = false;
    for (let i = Math.max(0, center - 2); i <= Math.min(rooms.length - 1, center + 2); i++) {
      const room = rooms[i];
      const door = i % 5;
      if (!doors.has(door)) doors.set(door, entrance(scene, room));
      doors.get(door)!.show(room, i * WIDTH);
      if (Math.abs(i - center) > 1) continue;
      const slot = i % 3;
      if (!offices.has(slot)) {
        const office = interior(scene, room, offices.get(0)?.furniture);
        offices.set(slot, office);
        if (plants) office.root.add(plants.clone());
        renderer.shadowMap.needsUpdate = true;
      }
      offices.get(slot)!.show(room, i * WIDTH);
    }
  }
  function sync(next: HallRoom[], id: string, walk: (id: string) => void) {
    const index = next.findIndex(room => room.id === id);
    if (index < 0) return;
    if (rooms.length !== next.length) renderer.shadowMap.needsUpdate = true;
    rooms = next;
    selected = index;
    onWalk = walk;
    if (nav.sync(rooms.map(room => room.id), id)) release();
    populate();
  }
  sync([{ id: '01', name: project, desks }], '01', () => {});
  return {
    sync,
    update(dt: number, enabled: boolean) {
      active = enabled;
      const delta = Math.min(dt, 0.08);
      time += delta;
      if (!enabled) release();
      const lateral = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
      const forward = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
      if (forward || lateral) {
        const entered = nav.walk(lateral, forward, delta * 3.25);
        if (nav.nearest() !== near) populate();
        if (entered) {
          selected = near;
          onWalk(entered);
        }
      }
      stride = THREE.MathUtils.damp(stride, forward || lateral ? 1 : 0, 9, delta);
      gloves.pose(camera.aspect, time, Math.sin(10 * time) * 0.032 * stride);
      for (const office of offices.values()) {
        const root = office.root;
        const index = root.position.x / WIDTH;
        root.visible = index < rooms.length && (index === near || (camera.position.z >= 0 && Math.abs(index - near) === 1));
        if (root.visible) office.animate(time);
      }
      renderer.clear();
      renderer.render(scene, camera);
      renderer.clearDepth();
      renderer.render(gloves.scene, gloves.camera);
      return active ? nav.focus() : -1;
    },
    goTo(index: number) {
      release();
      nav.goTo(index);
      if (nav.nearest() !== near) populate();
    },
    refresh(index: number) {
      if (Math.abs(selected - near) <= 1) offices.get(selected % 3)?.refresh(index);
    },
    dispose() {
      controller.abort();
      key.shadow.dispose();
      for (const group of [scene, gloves.scene]) group.traverse(object => {
        if (!(object instanceof THREE.Mesh)) return;
        object.geometry.dispose();
        object.material.map?.dispose();
        object.material.dispose();
      });
      renderer.dispose();
    },
  };
}
