import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { hallNavigation, WIDTH } from '../src/client/discovery/hall-layout';
import { folderKey, groupRooms } from '../src/client/discovery/rooms';
import { place } from '../src/client/m1/floor';
import { fitCamera } from '../src/client/m1/scene/layout';
import { blockerAt } from '../src/client/player/collide';
import type { Activity } from '../src/shared/m1';

function member(id: string, fields: Partial<Activity> = {}): Activity {
  return { id, name: id, root: id, provider: 'codex', status: '', detail: '', at: 1, ...fields };
}

test('M1.5 ranks active projects by latest activity and keeps local terminals out of the directory counts', () => {
  const local = 'C:\\work\\app';
  const other = 'D:\\work\\app';
  const items = [
    member('terminal', { seat: 0, at: 100, live: true }),
    member('hook', { at: 20 }),
    member('desktop', { project: '\\\\?\\c:\\WORK\\App\\', live: true, at: 2 }),
    member('swarm', { project: other, source: 'swarm', live: true, at: 3 }),
    member('agy', { project: 'd:/work/app', provider: 'agy', at: 30 }),
    member('unknown', { project: '', at: 40 }),
  ];
  const rooms = groupRooms(local, items);
  assert.deepEqual(rooms.map((r) => [r.folder, r.name, r.local, r.members.map((m) => m.id)]), [
    [other, 'app', false, ['swarm', 'agy']],
    [local, 'app', true, ['desktop', 'hook']],
    ['', '未知项目', false, ['unknown']],
  ]);
  assert.equal(items[0].id, 'terminal');
  assert.deepEqual(groupRooms(local, [items[0]]), [{ folder: local, name: 'app', members: [], local: true }]);
});

test('M1.5 groups UNC aliases, keeps distinct absolute paths apart and retains an empty local room', () => {
  const rooms = groupRooms('/app', [
    member('a', { project: '\\\\?\\UNC\\server\\share\\app' }),
    member('b', { project: '\\\\SERVER\\share\\APP' }),
    member('c', { project: '/App' }),
    member('d', { project: '/' }),
    member('e', { project: '' }),
  ]);
  assert.deepEqual(rooms.map((room) => room.members.length), [2, 1, 1, 1, 0]);
  assert.ok(rooms.at(-1)?.local);
});

test('M1.5 keeps the selected room and its number as activity alternates between Windows aliases', () => {
  const local = 'C:\\work\\app';
  const first = member('a', { project: 'D:\\work\\app', at: 2 });
  const second = member('b', { project: 'd:/work/app/', at: 1 });
  const [selected] = groupRooms(local, [first, second]);
  const key = folderKey(selected.folder);
  const numbers = new Map([[key, '02']]);
  const rooms = groupRooms(local, [first, { ...second, at: 3 }]);
  const current = rooms.find((room) => folderKey(room.folder) === key);
  assert.ok(current);
  assert.equal(current.folder, second.project);
  assert.equal(current.members.length, 2);
  assert.equal(numbers.get(folderKey(current.folder)), '02');
  assert.notEqual(folderKey(local), key);
});

test('M1.5 keeps overflow seats across rooms and yields only occupied terminal slots on refresh', () => {
  const members = Array.from({ length: 16 }, (_, i) => member(String(i)));
  const reserved = new Set([0, 4, 9]);
  const first = place(members, reserved, new Map());
  assert.equal(first.size, members.length);
  assert.equal(new Set([...first.values(), ...reserved]).size, members.length + reserved.size);
  assert.equal(first.get('15'), 18);
  reserved.add(3);
  const next = place(members.slice(1).reverse(), reserved, first);
  assert.equal(next.size, members.length - 1);
  assert.equal(next.get('2'), 1);
  for (const [id, index] of next) {
    assert.ok(!reserved.has(index));
    if (id !== '2') assert.equal(index, first.get(id));
  }
  assert.equal(place([], reserved, next).size, 0);
});

test('M1.5 frames both entrance signs, walks straight inside and focuses desks in every room', () => {
  const camera = new THREE.PerspectiveCamera();
  const nav = hallNavigation(camera, 6);
  const ids = ['01', '02', '03'];
  for (const [index, id] of ids.entries()) {
    nav.sync(ids, id);
    camera.updateMatrixWorld();
    for (const aspect of [4 / 3, 16 / 9, 21 / 9]) {
      fitCamera(camera, aspect);
      for (const i of [index, index === 2 ? 1 : index + 1]) {
        for (const x of [-2.69, 2.69]) {
          const clip = new THREE.Vector3(i * WIDTH + x, 3.055, 0.185).project(camera);
          assert.ok(Math.max(Math.abs(clip.x), Math.abs(clip.y), Math.abs(clip.z)) <= 1);
        }
      }
    }
    assert.equal(nav.focus(), -1);
    for (let j = 0; j < 48; j++) nav.walk(0, 1, 0.15);
    assert.ok(camera.position.z < -1.5);
    for (let desk = 0; desk < 6; desk++) {
      nav.goTo(desk);
      assert.equal(nav.nearest(), index);
      assert.equal(blockerAt(nav.body, camera.position.x, camera.position.z, 0), null);
      assert.equal(nav.focus(), desk);
      camera.rotation.y += Math.PI;
      assert.equal(nav.focus(), -1);
    }
  }
});

test('M1.5 corridor has solid ends and walls, crossing an open door switches projects without teleporting', () => {
  const camera = new THREE.PerspectiveCamera();
  const nav = hallNavigation(camera, 6);
  const ids = ['01', '02', '03'];
  nav.sync(ids, '01');
  camera.rotation.y = 0;
  const entered: string[] = [];
  function walk(right: number, forward: number, steps: number) {
    for (let i = 0; i < steps; i++) {
      const id = nav.walk(right, forward, 0.1);
      if (!id) continue;
      const arrival = camera.position.clone();
      entered.push(id);
      assert.equal(nav.sync(ids, id), false);
      assert.deepEqual(camera.position, arrival);
    }
  }
  walk(-1, 0, 60);
  assert.ok(camera.position.x > -4 && camera.position.x < -3.6);
  walk(1, 0, 77);
  walk(0, 1, 60);
  assert.ok(camera.position.z > 0);
  walk(0, -1, 20);
  walk(1, 0, 40);
  assert.deepEqual(entered, []);
  walk(0, 1, 46);
  assert.deepEqual(entered, ['02']);
  assert.ok(camera.position.z < -2);
  walk(1, 0, 80);
  assert.ok(camera.position.x < WIDTH + 1.6);
  walk(0, -1, 52);
  walk(1, 0, 140);
  assert.ok(camera.position.x > 19.6 && camera.position.x < 20);
  const x = camera.position.x;
  nav.sync(['02', '03'], '02');
  assert.equal(camera.position.x, x - WIDTH);
});
