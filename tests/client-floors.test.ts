import test from 'node:test';
import assert from 'node:assert/strict';
import { FLOOR, WING, WING_DESKS, wingMinZ } from '../src/shared/layout.js';
import type { FloorInfo } from '../src/shared/protocol.js';
import { builtFloors, pastTheWing, seatBuilt } from '../src/client/core/floors.js';
import { store } from '../src/client/state/index.js';

const project = (id: string, extra: Partial<FloorInfo> = {}) => ({ id, name: id, dir: `/tmp/${id}`, addedBy: 'test', addedAt: 0, waiting: 0, workers: 0, busy: 0, ...extra }) as FloorInfo;

test('the projects that are there leave out the ones still being cloned', () => {
  store.floors = [project('a'), project('b', { cloning: true }), project('c')];
  assert.deepEqual(
    builtFloors().map((f) => f.id),
    ['a', 'c'],
  );
});

test("a back office desk is there to sit at once the room's built out that far; any other seat always is", () => {
  const first = WING_DESKS.find((d) => d.wing === 1)!;
  const second = WING_DESKS.find((d) => d.wing === 2)!;
  store.floorPlan = { wing: 0, labels: {} };
  assert.equal(seatBuilt(first.id), false);
  assert.equal(seatBuilt('no-such-desk'), true);
  store.floorPlan = { wing: 1, labels: {} };
  assert.equal(seatBuilt(first.id), true);
  assert.equal(seatBuilt(second.id), false);
  store.floorPlan = { wing: WING.rows, labels: {} };
  assert.equal(seatBuilt(second.id), true);
});

test("past the wing: standing where the back office would be, further back than the room's goes", () => {
  const x = (WING.minX + WING.maxX) / 2;
  const deep = wingMinZ(WING.rows) + 0.5;
  assert.equal(pastTheWing({ x, y: 0, z: deep }, 0), true);
  assert.equal(pastTheWing({ x, y: 0, z: deep }, WING.rows), false);
  // In the room itself, or down on the street, it's not the back office.
  assert.equal(pastTheWing({ x, y: 0, z: FLOOR.minZ + 1 }, 0), false);
  assert.equal(pastTheWing({ x, y: -3, z: deep }, 0), false);
  assert.equal(pastTheWing({ x, y: 5, z: deep }, 0), false);
  assert.equal(pastTheWing({ x: WING.minX - 1, y: 0, z: deep }, 0), false);
});
