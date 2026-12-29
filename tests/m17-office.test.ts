import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Activity, Update } from '../src/shared/m1.js';
import { deliveryService } from '../src/server/m1/delivery.js';
import { directory } from '../src/server/m1/discovery.js';
import { antigravityBridge } from '../src/server/m1/bridge.js';
import type { inspectCodex } from '../src/server/discovery/native-codex.js';

function setup(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office17-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main: Activity = {
    id: 'one',
    root: 'one',
    thread: randomUUID(),
    name: 'one',
    project: '/atlas',
    at: Date.now(),
    source: 'codex',
    provider: 'codex',
    detail: '',
    status: '',
    codexIdle: true,
  };
  const child: Activity = { ...main, id: 'two', name: 'two', thread: randomUUID(), codexIdle: false };
  const team = (a: Activity): Activity => ({
    ...a,
    id: 'team-' + a.id,
    root: 'team-one',
    source: 'swarm',
    thread: createHash('sha256').update(a.thread!).digest('hex'),
  });
  const rows = [main, child, team(main), team(child)];
  const view = () => directory([], rows);
  const calls: unknown[][] = [];
  let info: Awaited<ReturnType<typeof inspectCodex>> = { state: 'unloaded' };
  const start = () =>
    deliveryService(
      async () => view(),
      antigravityBridge(dir),
      {
        inspectCodex: async () => info,
        wakeCodex: async (...args) => {
          calls.push(args);
          return 'accepted';
        },
        deliverCodex: async (...args) => {
          calls.push(args);
          return args[2] ? 'accepted' : 'queued';
        },
      },
      () => true,
      {
        online: () => true,
        installed: () => true,
        install() {},
        close() {},
        send: async (...args) => {
          calls.push(args);
          return 'accepted';
        },
      },
      dir,
    );
  const service = start();
  t.after(() => service.close());
  const get = (id: string) => service.describe(view()).find((a) => a.id === id)!;
  async function send(row: Activity) {
    const result: Extract<Update, { type: 'delivery' }>[] = [];
    await service.submit(
      { i: -1, type: 'intervene', id: row.id, target: row.delivery!.key, text: '请核对测试', nonce: randomUUID() },
      (m) => result.push(m),
      () => true,
    );
    return result.at(-1)?.state;
  }
  async function probe(a: Activity, status: typeof info) {
    info = status;
    service.probe(a);
    await new Promise((r) => setImmediate(r));
  }
  return {
    main,
    child,
    rows,
    get,
    send,
    probe,
    calls,
    service,
    start,
    dir,
    change(status: typeof info) {
      info = status;
    },
  };
}

for (const state of ['offline', 'restricted'] as const) {
  test('M1.7 blocks relay when the verified lead becomes ' + state, async (t) => {
    const f = setup(t);
    const old = f.get('team-two');
    assert.equal(old.delivery?.mode, 'relay');
    await f.probe(f.main, { state });
    assert.equal(f.get('team-one').delivery, undefined);
    assert.equal(f.get('team-two').delivery, undefined);
    assert.equal(await f.send(old), 'failed');
    assert.equal(f.calls.length, 0);
  });
}

for (const state of ['active', 'idle'] as const) {
  test('M1.9 rechecks a writable ' + state + ' lead without claiming direct delivery', async (t) => {
    const f = setup(t);
    const desk = f.get('team-two');
    assert.equal(desk.delivery?.mode, 'relay');
    f.change({ state, direct: true, turn: state === 'active' ? 'lead-turn' : undefined });
    assert.equal(await f.send(desk), 'accepted');
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0][0], f.main.thread);
    assert.match(String(f.calls[0][1]), /two.*转达.*\n请核对测试/);
    assert.equal(f.calls[0][2], state === 'active' ? 'lead-turn' : undefined);
  });
}

test('M1.7 rechecks an unseen lead before queueing a relay', async (t) => {
  const f = setup(t);
  const worker = f.get('team-two');
  f.change({ state: 'restricted' });
  assert.equal(await f.send(worker), 'failed');
  assert.equal(f.get('team-two').delivery, undefined);
  assert.equal(f.calls.length, 0);
});

test('M1.7 sends directly to the exact live Swarm member only if it accepts the active turn', async (t) => {
  const f = setup(t);
  const old = f.get('team-two');
  assert.equal(old.delivery?.mode, 'relay');
  await f.probe(f.child, { state: 'active', turn: 't2', direct: true });
  const now = f.get('team-two');
  assert.equal(now.delivery?.mode, 'steer');
  assert.equal(await f.send(old), 'failed');
  assert.equal(await f.send(now), 'accepted');
  assert.deepEqual(f.calls, [[f.child.thread, '请核对测试', 't2', f.main.thread]]);
});

test('M1.8 invalidates an Antigravity member address after a family change or lost verification', async (t) => {
  const f = setup(t);
  const member: Activity = { ...f.child, source: 'agy', provider: 'agy' };
  f.rows.splice(0, f.rows.length, member);
  const old = f.get(member.id);
  assert.equal(old.delivery?.mode, 'sidecar');
  f.rows[0] = { ...member, root: 'different-family' };
  assert.equal(await f.send(old), 'failed');
  const latest = f.get(member.id);
  f.rows[0] = { ...f.rows[0], blocked: '只读' };
  assert.equal(await f.send(latest), 'failed');
  assert.equal(f.get(member.id).delivery, undefined);
  assert.equal(f.calls.length, 0);
});

test('M1.8 pins the parent on child wake and drops the old address after a change of owner', async (t) => {
  const f = setup(t);
  const old = f.get('team-two');
  await f.probe(f.child, { state: 'idle', direct: true });
  const desk = f.get('team-two');
  assert.equal(desk.delivery?.mode, 'wake');
  assert.equal(await f.send(old), 'failed');
  assert.equal(await f.send(desk), 'accepted');
  assert.deepEqual(f.calls, [[f.child.thread, '请核对测试', f.main.thread]]);
  await f.probe(f.child, { state: 'active', turn: 'a', direct: true });
  const active = f.get('team-two');
  f.main.thread = randomUUID();
  f.rows[2].thread = createHash('sha256').update(f.main.thread).digest('hex');
  assert.equal(await f.send(active), 'failed');
  assert.equal(f.calls.length, 1);
});
test('M1.7 an unloaded root uses its own queue, a loaded idle root can start a turn in place', async (t) => {
  const f = setup(t);
  const desk = f.get('team-one');
  assert.equal(desk.delivery?.mode, 'queue');
  assert.equal(await f.send(desk), 'queued');
  const fingerprint = createHash('sha256').update('请核对测试').digest('hex');
  assert.ok(f.service.replies(f.main.thread!)?.has(fingerprint));
  assert.equal(f.service.replies(f.child.thread!), undefined);
  await f.probe(f.main, { state: 'idle', direct: true });
  const awake = f.get('team-one');
  assert.equal(awake.delivery?.mode, 'wake');
  assert.equal(await f.send(awake), 'accepted');
  assert.deepEqual(f.calls, [
    [f.main.thread, '请核对测试', undefined],
    [f.main.thread, '请核对测试'],
  ]);
});
test('M1.7 a project mismatch blocks direct input and relay, including changes after choosing a desk', async (t) => {
  const f = setup(t);
  const lead = f.get('team-one'),
    member = f.get('team-two');
  assert.equal(lead.delivery?.mode, 'queue');
  assert.equal(member.delivery?.mode, 'relay');
  f.main.project = '/unrelated';
  assert.equal(await f.send(lead), 'failed');
  assert.equal(await f.send(member), 'failed');
  assert.equal(f.get('team-one').delivery, undefined);
  assert.equal(f.get('team-two').delivery, undefined);
  assert.equal(f.calls.length, 0);
});
test('M1.7 Sidecar authorizes only acknowledged public replies for this thread after restart', async (t) => {
  const f = setup(t);
  f.rows.splice(0, f.rows.length, { ...f.main, source: 'agy', provider: 'agy' });
  const row = f.get('one');
  assert.equal(row.delivery?.mode, 'sidecar');
  assert.equal(await f.send(row), 'accepted');
  const [id, body] = f.calls[0];
  assert.equal(id, f.main.thread);
  const tag = String(body).match(/<office-reply id="([0-9a-f-]{36})">/)![1];
  f.service.close();
  const data = readFileSync(path.join(f.dir, 'office-receipts.json'), 'utf8');
  assert.ok(!data.includes('请核对测试') && !data.includes(f.main.thread!));
  const next = f.start();
  assert.ok(next.replies(f.main.thread!)?.has(tag));
  assert.equal(next.replies(f.child.thread!), undefined);
  next.close();
});
