import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FloorPlanStore } from '../src/server/floorplan.js';
import { DEFAULT_LABELS, MAX_LABEL, SIGN_COLORS, SIGN_PAIRS, cleanLabel, cleanPlan, defaultLabel, signKey } from '../src/shared/floorplan.js';
import { BEANBAGS, DESKS, WING, WING_DESKS, beanbagsOut, builtDesks, nextFreeSeat } from '../src/shared/layout.js';

function withDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-office-floorplan-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('signs go up over a pair of desks, get changed and come down, and stay across restarts', () => {
  withDir((dir) => {
    const plan = new FloorPlanStore(dir);
    // Desk 3 faces desk 1 back to back, so they share one sign.
    const hung = plan.label('desk-3', '  Code   cleanup ', SIGN_COLORS[4].color, 'Ada');
    // The pair came with its own sign, Front/Back/Lib/Other in turn.
    assert.ok(typeof hung !== 'string' && hung.label && hung.old?.text === 'Front');
    assert.deepEqual({ ...plan.state().labels['desk-3'], at: 0 }, { text: 'Code cleanup', color: SIGN_COLORS[4].color, by: 'Ada', at: 0 });
    assert.deepEqual({ ...plan.state().labels['desk-1'], at: 0 }, { text: 'Code cleanup', color: SIGN_COLORS[4].color, by: 'Ada', at: 0 });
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

test('each back-to-back pair has one sign, Front, Back, Lib, Other in turn', () => {
  withDir((dir) => {
    const plan = new FloorPlanStore(dir);
    const labels = plan.state().labels;
    assert.deepEqual(DEFAULT_LABELS.map((d) => d.text), ['Front', 'Back', 'Lib', 'Other']);
    assert.equal(SIGN_PAIRS.size, [...DESKS, ...WING_DESKS].length / 2, 'one sign per pair of desks');
    for (const [key, ids] of SIGN_PAIRS) {
      assert.equal(ids.length, 2, key);
      assert.equal(signKey(key), key);
      assert.equal(labels[ids[0]].text, labels[ids[1]].text, `${ids.join(' and ')} share a sign`);
      assert.equal(labels[ids[0]].color, labels[ids[1]].color);
      assert.equal(labels[key].text, defaultLabel(key).text);
    }
    // Desk 3 shares desk 1's sign; desk 2 and desk 4 (the pair next to it) have the next one.
    assert.equal(labels['desk-3'].text, 'Front');
    assert.deepEqual({ text: labels['desk-1'].text, color: labels['desk-1'].color, by: labels['desk-1'].by }, { text: 'Front', color: DEFAULT_LABELS[0].color, by: '' });
    assert.equal(labels['desk-2'].text, 'Back');
    assert.equal(labels['desk-4'].text, 'Back');
    assert.equal(labels['desk-5'].text, 'Lib');
    assert.equal(labels[WING_DESKS[0].id].text, defaultLabel(WING_DESKS[0].id).text);
    assert.equal(plan.label('desk-2', 'Payments', undefined, 'Ada').old?.text, 'Back');
    assert.equal(plan.state().labels['desk-4'].text, 'Payments');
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
    // A blank text is a sign that was taken down, and it stays down; its pair shares it.
    assert.equal(plan.labels['desk-2'].text, '');
    assert.equal(plan.labels['desk-4'].text, '');
    // Every other pair falls back to the one it starts out with; desk 1's pair shares its sign.
    assert.equal(plan.labels['desk-3'].text, 'Ops');
    assert.equal(plan.labels['desk-5'].text, DEFAULT_LABELS[2].text);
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
