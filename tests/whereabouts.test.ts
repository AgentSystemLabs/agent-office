import test from 'node:test';
import assert from 'node:assert/strict';
import { whereabouts } from '../src/client/ui/whereabouts.js';
import type { PeerInfo } from '../src/shared/protocol.js';

function peer(x: number, z: number, extra: Partial<PeerInfo> = {}, y = 0): PeerInfo {
  return { id: 'p', name: 'P', color: '#fff', look: { skin: 0, hair: 0, style: 0 }, x, y, z, rotY: 0, moving: false, voice: false, muted: false, sharing: false, ...extra };
}

test('in the room, what they are up to is said in words', () => {
  assert.equal(whereabouts(peer(0, 0, { smoking: true })), '🚬 on a smoke break');
  assert.equal(whereabouts(peer(0, 0, { golfing: true })), '🏌️ teeing off');
  assert.equal(whereabouts(peer(0, 0, { seat: 'couch:1' })), '🛋️ on the couch');
  assert.equal(whereabouts(peer(0, 0, { doing: "💻 in Pixel's terminal" })), "💻 in Pixel's terminal");
  assert.equal(whereabouts(peer(0, 0, { seat: 'office-missing:0' })), undefined);
});

test('someone on the 2D view is on the 2D view, unless they have something open', () => {
  assert.equal(whereabouts(peer(0, 0, { lite: true })), '📱 on the 2D view');
  assert.equal(whereabouts(peer(0, 0, { lite: true, doing: "💻 in Pixel's terminal" })), "💻 in Pixel's terminal");
});
