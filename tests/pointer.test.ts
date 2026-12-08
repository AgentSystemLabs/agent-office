import test from 'node:test';
import assert from 'node:assert/strict';
import { isMovementSpike } from '../src/client/player/pointer.js';

// Chrome/Edge on Windows occasionally report a single pointermove with a movementX/Y in the
// thousands (a pointer-acceleration glitch), which used to snap the view to the floor or ceiling;
// isMovementSpike is what tells the real stick-drag-sized movements from those.

test('isMovementSpike only flags jumps past the threshold, on either axis', () => {
  assert.equal(isMovementSpike(10, -15), false);
  assert.equal(isMovementSpike(200, 0), false);
  assert.equal(isMovementSpike(201, 0), true);
  assert.equal(isMovementSpike(0, -500), true);
  assert.equal(isMovementSpike(-900, 3), true);
});
