import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { blockerAt } from '../src/client/player/collide';
import { arrive, BACK, fitCamera, floorPlan, focusedDesk, HALL, move, station } from '../src/client/m1/scene/layout';

test('M1 entrance frames the sign and all stations on both sides of the aisle', () => {
  const camera = new THREE.PerspectiveCamera();
  arrive(floorPlan(6), camera, -1);
  camera.updateMatrixWorld();
  for (const aspect of [4 / 3, 16 / 9, 21 / 9]) {
    fitCamera(camera, aspect);
    const visible = (x: number, y: number, z: number) => {
      const clip = new THREE.Vector3(x, y, z).project(camera);
      assert.ok(Math.max(Math.abs(clip.x), Math.abs(clip.y), Math.abs(clip.z)) <= 1, `outside view at ${x},${y},${z}`);
    };
    for (const side of [-1, 1]) visible(side * 2.69, 3.055, 0.185);
    for (let i = 0; i < 6; i++) {
      const { x, z, side } = station(i);
      visible(x + side * 0.20, 0.91, z + 0.72);
      visible(x, 2.28, z);
      visible(x - side, 1.3, z);
    }
    assert.equal(focusedDesk(camera, 6), -1);
  }
});

test('M1 shortcuts leave the player clear of the chairs and facing the correct interactive desk', () => {
  for (const count of [2, 4, 6]) {
    const body = floorPlan(count);
    const camera = new THREE.PerspectiveCamera();
    arrive(body, camera, -1);
    for (let i = 0; i < count; i++) {
      arrive(body, camera, i);
      assert.equal(blockerAt(body, body.pos.x, body.pos.z, 0), null);
      assert.equal(focusedDesk(camera, count), i);
      camera.rotation.y += Math.PI;
      assert.equal(focusedDesk(camera, count), -1);
    }
    arrive(body, camera, -1);
    assert.equal(focusedDesk(camera, count), -1);
  }
});

test('M1 walks through the opening, stops at walls and chairs and normalizes diagonals', () => {
  const body = floorPlan(6);
  const home = () => arrive(body, new THREE.PerspectiveCamera(), -1);
  function walk(right: number, forward: number, steps = 80) {
    for (let i = 0; i < steps; i++) move(body, 0, right, forward, 0.15);
  }
  home();
  const start = body.pos.clone();
  walk(1, 1, 1);
  assert.ok(Math.abs(body.pos.distanceTo(start) - 0.15) < 1e-6);
  home();
  walk(0, 1);
  assert.ok(body.pos.z < BACK + 0.56 && body.pos.z > BACK);
  walk(0, -1, 100);
  assert.ok(body.pos.z > HALL - 0.35 && body.pos.z < HALL);
  walk(1, 0);
  assert.ok(body.pos.x > 7.65 && body.pos.x < 8);
  walk(0, 1);
  assert.ok(body.pos.z > 0 && body.pos.z < 0.5);
  home();
  walk(0, 1, 33);
  assert.ok(Math.abs(body.pos.z - station(0).z) < 1e-6);
  walk(-1, 0);
  assert.ok(body.pos.x < -1.49 && body.pos.x > -1.54);
});
