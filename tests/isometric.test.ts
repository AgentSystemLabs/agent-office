import assert from 'node:assert/strict';
import test from 'node:test';
import { floorBoxes, overviewBounds, overviewSeats } from '../src/client/features/isometric/layout';
import { OFFICE_PLAN, planOf } from '../src/shared/maps';
import { officeLoginUrl, officeView } from '../src/shared/office-views';

test('the floor route survives login while external return targets are discarded', () => {
  assert.equal(officeLoginUrl('/isometric'), '/login?next=/isometric');
  assert.equal(officeView('/isometric'), '/isometric');
  assert.equal(officeLoginUrl('/lite'), '/login?next=/lite');
  assert.equal(officeView('//example.org/isometric'), '/');
});

test('the office view fits the wing and only lists desks that the floor has built', () => {
  assert.equal(overviewSeats(OFFICE_PLAN, 0).length, 16);
  assert.equal(overviewSeats(OFFICE_PLAN, 1).length, 18);
  assert.equal(overviewSeats(OFFICE_PLAN, 2).length, 20);
  assert.ok(overviewBounds(OFFICE_PLAN, 2).minZ < OFFICE_PLAN.bounds.minZ);
  assert.ok(floorBoxes(OFFICE_PLAN, 2, new Set()).length > floorBoxes(OFFICE_PLAN, 0, new Set()).length);
});

test('alternate maps keep their desk coordinates and bounds, and overflow furniture is on demand', () => {
  const castle = planOf('castle', []);
  assert.notEqual(castle, OFFICE_PLAN);
  assert.deepEqual(overviewBounds(castle, 2), castle.bounds);
  assert.equal(overviewSeats(castle, 1)[0], castle.desks[0]);
  const none = floorBoxes(castle, 1, new Set());
  const occupied = floorBoxes(castle, 1, new Set([castle.overflow[0].id]));
  assert.equal(occupied.length, none.length + 1);
});
