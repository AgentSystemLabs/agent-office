import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FloorPlanStore } from '../src/server/floorplan.js';
import { DEFAULT_LABELS, MAX_LABEL, SIGN_COLORS, SIGN_ISLANDS, cleanLabel, cleanPlan, defaultLabel, signKey } from '../src/shared/floorplan.js';
import { BEANBAGS, DESKS, DESK_BY_ID, WING, WING_DESKS, beanbagsOut, builtDesks, nextFreeSeat } from '../src/shared/layout.js';

function withDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-office-floorplan-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('signs go up over an island of four desks, get changed and come down, and stay across restarts', () => {
  withDir((dir) => {
    const plan = new FloorPlanStore(dir);
    // Desks 1-4 are an island (two pairs side by side) and share one sign.
    const hung = plan.label('desk-3', '  Code   cleanup ', SIGN_COLORS[4].color, 'Ada');
    // The island came with its own sign, Front/Back/Lib/Other in turn.
    assert.ok(typeof hung !== 'string' && hung.label && hung.old?.text === 'Front');
    for (const id of ['desk-1', 'desk-2', 'desk-3', 'desk-4']) {
      assert.deepEqual({ ...plan.state().labels[id], at: 0 }, { text: 'Code cleanup', color: SIGN_COLORS[4].color, by: 'Ada', at: 0 }, id);
    }
    // A color that isn't one of the signs' is the first one.
    const changed = plan.label('desk-1', 'Operations', '#123456', 'Bo');
    assert.ok(typeof changed !== 'string' && changed.old?.text === 'Code cleanup');
    assert.equal(plan.state().labels['desk-3'].color, SIGN_COLORS[0].color);
    // Across a restart.
    assert.equal(new FloorPlanStore(dir).state().labels['desk-3'].text, 'Operations');
    const down = plan.label('desk-3', '', undefined, 'Bo');
    assert.ok(typeof down !== 'string' && !down.label && down.old?.text === 'Operations');
    // A sign taken down stays down, across a restart too.
    assert.equal(new FloorPlanStore(dir).state().labels['desk-3'].text, '');
    assert.equal(new FloorPlanStore(dir).state().labels['desk-1'].text, '');
    // Taking down a sign that isn't there does nothing.
    assert.deepEqual(plan.label('desk-3', ' ', undefined, 'Bo'), {});
  });
});

test('each island of four desks has one sign, Front, Back, Lib, Other in turn', () => {
  withDir((dir) => {
    const plan = new FloorPlanStore(dir);
    const labels = plan.state().labels;
    assert.deepEqual(DEFAULT_LABELS.map((d) => d.text), ['Front', 'Back', 'Lib', 'Other']);
    // The room's 16 desks are 4 islands of 4; the back office's rows are one island each.
    const room = [...SIGN_ISLANDS.values()].filter((ids) => ids.every((id) => !DESK_BY_ID.get(id)!.wing));
    assert.equal(room.length, DESKS.length / 4, 'one sign per island of four');
    for (const ids of room) assert.equal(ids.length, 4, ids.join(','));
    for (const [key, ids] of SIGN_ISLANDS) {
      assert.equal(signKey(key), key);
      for (const id of ids) {
        assert.equal(labels[id].text, labels[key].text, `${id} shares ${key}'s sign`);
        assert.equal(labels[id].color, labels[key].color);
        assert.equal(signKey(id), key);
      }
      assert.equal(labels[key].text, defaultLabel(key).text);
    }
    // Desks 1-4 share one sign; desks 5-8 have the next.
    assert.deepEqual({ text: labels['desk-1'].text, color: labels['desk-1'].color, by: labels['desk-1'].by }, { text: 'Front', color: DEFAULT_LABELS[0].color, by: '' });
    for (const id of ['desk-2', 'desk-3', 'desk-4']) assert.equal(labels[id].text, 'Front', id);
    for (const id of ['desk-5', 'desk-6', 'desk-7', 'desk-8']) assert.equal(labels[id].text, 'Back', id);
    assert.equal(labels['desk-9'].text, 'Lib');
    assert.equal(labels['desk-13'].text, 'Other');
    assert.equal(labels[WING_DESKS[0].id].text, defaultLabel(WING_DESKS[0].id).text);
    plan.label('desk-2', 'Payments', undefined, 'Ada');
    for (const id of ['desk-1', 'desk-2', 'desk-3', 'desk-4']) assert.equal(plan.state().labels[id].text, 'Payments', id);
    assert.equal(plan.state().labels['desk-5'].text, 'Back');
  });
});

test('only desks get signs: not bean bags, kiosks or the meeting table', () => {
  withDir((dir) => {
    const plan = new FloorPlanStore(dir);
    for (const id of ['beanbag-1', 'station-queue', 'meeting-1', 'nope']) assert.equal(typeof plan.label(id, 'Ops', undefined, 'Ada'), 'string', id);
    // The back office's desks can have one before they're built, ready for when they are.
    assert.equal(typeof plan.label(WING_DESKS[0].id, 'Ops', undefined, 'Ada'), 'object');
  });
});

test("a sign's text is one tidy line, no longer than a sign", () => {
  assert.equal(cleanLabel('a\nb\tc\u0007d'), 'a b c d');
  assert.equal([...cleanLabel('🚀'.repeat(40))].length, MAX_LABEL);
  assert.equal(cleanLabel(42), '');
});

test('the back office goes back a row at a time, as far as it can, and walls up only when nobody is there', () => {
  withDir((dir) => {
    const plan = new FloorPlanStore(dir);
    assert.equal(plan.wing, 0);
    assert.equal(typeof plan.shrink(() => false), 'string', 'nothing to wall up yet');
    for (let row = 1; row <= WING.rows; row++) {
      const came = plan.expand();
      assert.deepEqual(came, WING_DESKS.filter((d) => d.wing === row).map((d) => d.id));
    }
    assert.equal(typeof plan.expand(), 'string', "it can't go back any further");
    assert.equal(new FloorPlanStore(dir).wing, WING.rows, 'it stays built across a restart');
    const last = WING_DESKS.filter((d) => d.wing === WING.rows);
    assert.match(plan.shrink((id) => id === last[1].id) as string, new RegExp(last[1].label));
    assert.equal(plan.wing, WING.rows);
    assert.deepEqual(plan.shrink(() => false), last.map((d) => d.id));
    assert.equal(plan.wing, WING.rows - 1);
  });
});

test('a broken or tampered plan file comes back as what is valid of it', () => {
  withDir((dir) => {
    writeFileSync(path.join(dir, 'floorplan.json'), JSON.stringify({ wing: 99, labels: { 'desk-1': { text: 'Ops', color: 'red' }, 'beanbag-2': { text: 'x' }, 'desk-2': { text: '   ' } } }));
    const plan = new FloorPlanStore(dir).state();
    assert.equal(plan.wing, WING.rows);
    assert.equal(plan.labels['desk-1'].text, 'Ops');
    assert.equal(plan.labels['desk-1'].color, SIGN_COLORS[0].color);
    // The island's key entry wins, and the whole island shares it.
    for (const id of ['desk-1', 'desk-2', 'desk-3', 'desk-4']) assert.equal(plan.labels[id].text, 'Ops', id);
    // An island with no stored sign falls back to the one it starts out with.
    assert.equal(plan.labels['desk-5'].text, defaultLabel('desk-5').text);
    assert.equal(plan.labels['beanbag-2'], undefined);
    writeFileSync(path.join(dir, 'floorplan.json'), '{nope');
    assert.deepEqual(new FloorPlanStore(dir).state(), cleanPlan(undefined));
    assert.ok(readFileSync(path.join(dir, 'floorplan.json'), 'utf8'));
  });
});

test('new workers take the back office desks once it is built, before any bean bag', () => {
  const taken = new Set(DESKS.map((d) => d.id));
  assert.equal(nextFreeSeat((id) => taken.has(id))?.id, BEANBAGS[0].id, 'with no back office, the bean bags come out');
  assert.equal(nextFreeSeat((id) => taken.has(id), 1)?.id, WING_DESKS[0].id);
  // Bean bags only come out once the back office's desks are taken too.
  assert.equal(beanbagsOut((id) => taken.has(id)).size, 1);
  assert.equal(beanbagsOut((id) => taken.has(id), 1).size, 0);
  for (const d of builtDesks(1)) taken.add(d.id);
  assert.equal(beanbagsOut((id) => taken.has(id), 1).size, 1);
  assert.equal(nextFreeSeat((id) => taken.has(id), 1)?.id, BEANBAGS[0].id);
});
