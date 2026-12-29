import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Activity, Update, Request } from '../src/shared/m1.js';
import { deliveryService } from '../src/server/m1/delivery.js';
import { directory, watchSources } from '../src/server/m1/discovery.js';
import { antigravityBridge } from '../src/server/m1/bridge.js';

type Receipt = Extract<Update, { type: 'delivery' }>;
test('M1.6 retains verified history for a quiet member without granting a direct or offline route', async (t) => {
  const id = randomUUID(),
    hash = createHash('sha256').update(id).digest('hex');
  const member: Activity = {
    id: 'sw_1111111111111111-dev',
    root: 'sw_1111111111111111',
    source: 'swarm',
    provider: 'codex',
    name: 'dev',
    at: Date.now(),
    status: '',
    detail: '',
    thread: hash,
  };
  const lead: Activity = { ...member, source: 'codex', id: 'desk', root: 'desk', thread: randomUUID() };
  const watch = watchSources([
    {
      name: 'Swarm',
      read: async () => [member, lead],
      online: async () => false,
      links: async (keys) => new Map(keys.has(hash) ? [[hash, id]] : []),
    },
  ]);
  t.after(() => watch.close());
  watch.poll();
  await new Promise((r) => setImmediate(r));
  watch.snapshot([]);
  await new Promise((r) => setImmediate(r));
  const snapshot = watch.snapshot([]);
  assert.equal(snapshot.items.find((x) => x.id === member.id)?.readable, true);
  assert.ok(snapshot.items.every((x) => !x.delivery));
  assert.equal(watch.codexLink(member.id), 'codex://threads/' + id);
  assert.ok(!JSON.stringify(snapshot).includes(id));
  member.thread = 'f'.repeat(64);
  watch.snapshot([]);
  assert.equal(watch.codexLink(member.id), undefined);
});
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office input '));
  const config = path.join(dir, 'hooks.json');
  const bridge = antigravityBridge(dir);
  t.after(() => {
    bridge.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const lead: Activity = {
    name: 'Lead',
    project: '/tmp/p',
    id: 'cx1',
    root: 'cx1',
    thread: randomUUID(),
    provider: 'codex',
    source: 'codex',
    at: Date.now(),
    status: '',
    detail: '',
  };
  const ag: Activity = {
    ...lead,
    name: 'Child',
    id: 'ag2',
    root: 'ag1',
    provider: 'agy',
    source: 'agy',
    thread: randomUUID(),
  };
  const calls: unknown[][] = [];
  let turn: string | undefined;
  let rows = [lead, ag];
  const current = () => directory([], rows);
  const service = deliveryService(
    async () => current(),
    bridge,
    {
      inspectCodex: async () => (turn ? { state: 'active', turn, direct: true } : { state: 'unloaded' }),
      wakeCodex: async () => 'failed',
      deliverCodex: async (...args) => {
        calls.push(args);
        return args[2] ? 'accepted' : 'queued';
      },
    },
    () => true,
    { installed: () => false, online: () => false, install() {}, send: async () => 'failed', close() {} },
  );
  const snapshot = () => service.describe(current());
  const responses: Receipt[] = [];
  const message = (row: Activity): Request => ({
    type: 'intervene',
    id: row.id,
    i: -1,
    nonce: randomUUID(),
    target: row.delivery!.key,
    text: '请继续本轮\n中文语音 & $PATH',
  });
  const send = async (m: Request, online = true) => {
    await service.submit(
      m,
      (m) => responses.push(m),
      () => online,
    );
    return responses.at(-1)!.state;
  };
  function invoke(id: string, event = 'PreInvocation', target = id) {
    return new Promise((resolve, reject) => {
      const command = JSON.parse(readFileSync(config, 'utf8'))['agent-office-input-v1'].PreInvocation[0].command;
      const child = spawn(command, { shell: true, windowsHide: true });
      const transcriptPath = '~/.gemini/antigravity/brain/' + target + '/.system_generated/logs/transcript.jsonl';
      child.stdin.end(
        JSON.stringify({ hookEventName: event, conversationId: id, rootConversationId: lead.thread, transcriptPath }),
      );
      let data = '';
      child.stdout.setEncoding('utf8').on('data', (d) => (data += d));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) return reject(Error('hook exit ' + code));
        try {
          resolve(JSON.parse(data));
        } catch (error) {
          reject(error);
        }
      });
    });
  }
  t.after(() => service.close());
  return {
    lead,
    ag,
    dir,
    config,
    calls,
    service,
    bridge,
    responses,
    message,
    snapshot,
    send,
    invoke,
    set: (items: Activity[]) => {
      rows = items;
    },
    probe: async (id: string) => {
      turn = id;
      service.probe(lead);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test('M1.6 binds a fresh address, exact turn and unique request even across concurrent submissions', async (t) => {
  const f = fixture(t);
  const [desk, agy] = f.snapshot();
  assert.equal(agy.setup, true);
  assert.equal(desk.delivery?.mode, 'queue');
  assert.equal(JSON.stringify(desk).includes(f.lead.thread!), false);
  const m = f.message(desk);
  await Promise.all([f.send(m), f.send(m)]);
  assert.deepEqual(f.calls, [[f.lead.thread, m.text, undefined]]);
  assert.equal(await f.send({ ...m, nonce: randomUUID() }, false), 'failed');
  assert.equal(await f.send({ ...m, text: '\0', nonce: randomUUID() }), 'failed');
  await f.probe('turn123');
  const live = f.snapshot()[0];
  assert.equal(live.delivery?.mode, 'steer');
  assert.equal(live.delivery?.stable, desk.delivery?.stable);
  assert.equal(await f.send(f.message(desk)), 'failed');
  assert.equal(await f.send(f.message(live)), 'accepted');
  assert.deepEqual(f.calls[1], [f.lead.thread, m.text, 'turn123']);
  f.set([{ ...f.lead, thread: randomUUID() }]);
  assert.equal(await f.send(f.message(live)), 'failed');
  assert.equal(f.calls.length, 2);
});

test('M1.6 relays only via a verified board owner, drops changed bindings and does not swap in a bystander', async (t) => {
  const f = fixture(t);
  const hash = (id: string) => createHash('sha256').update(id).digest('hex');
  const owner: Activity = {
    ...f.lead,
    source: 'swarm',
    id: 'sw_1111111111111111',
    root: 'sw_1111111111111111',
    thread: hash(f.lead.thread!),
  };
  const member = { ...owner, id: owner.id + '-frontend', name: 'frontend', thread: hash(randomUUID()) };
  f.set([owner, member]);
  assert.equal(f.snapshot()[1].delivery, undefined);
  f.set([owner, member, f.lead]);
  const worker = f.snapshot().find((r) => r.id === member.id)!;
  assert.equal(worker.delivery?.mode, 'relay');
  assert.equal(await f.send(f.message(worker)), 'queued');
  assert.equal(f.calls[0][0], f.lead.thread);
  assert.match(String(f.calls[0][1]), /frontend/);
  assert.equal(await f.send({ ...f.message(worker), text: '中'.repeat(4000) }), 'queued');
  assert.ok(String(f.calls[1][1]).length <= 4256);
  f.set([owner, { ...member, thread: hash(randomUUID()) }, f.lead]);
  assert.equal(await f.send(f.message(worker)), 'failed');
  f.set([owner, member, f.lead, { ...member, id: 'duplicate' }]);
  assert.equal(f.snapshot().find((r) => r.id === member.id)?.delivery, undefined);
  assert.equal(f.calls.length, 2);
});

test('M1.6 installs additively and only a matching Desktop PreInvocation can claim once', async (t) => {
  const f = fixture(t);
  const original = '{"keep":{"Stop":[]}}';
  writeFileSync(f.config, original);
  f.snapshot();
  f.service.enable();
  f.service.enable();
  const backups = readdirSync(f.dir).filter((file) => file.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(path.join(f.dir, backups[0]), 'utf8'), original);
  assert.deepEqual(JSON.parse(readFileSync(f.config, 'utf8')).keep, { Stop: [] });
  const target = f.ag.thread!;
  const m = f.message(f.snapshot()[1]);
  assert.equal(await f.send(m), 'queued');
  assert.equal(await f.send({ ...m, nonce: randomUUID() }), 'failed');
  assert.ok(!readFileSync(path.join(f.dir, 'agent-office-' + target + '.json'), 'utf8').includes('中文'));
  assert.deepEqual(await f.invoke(f.lead.thread!), {});
  assert.deepEqual(await f.invoke(target, 'PostInvocation'), {});
  assert.deepEqual(await f.invoke(target, 'PreInvocation', f.lead.thread!), {});
  const got = await Promise.all([f.invoke(target), f.invoke(target)]);
  const claimed = got.filter((value) => Object.keys(value as object).length) as {
    injectSteps: { userMessage: string }[];
  }[];
  assert.equal(claimed.length, 1);
  const prompt = claimed[0].injectSteps[0].userMessage;
  assert.ok(prompt.startsWith(m.text + '\n'));
  const tag = prompt.match(/<office-reply id="([0-9a-f-]{36})">/)![1];
  assert.ok(f.service.replies(target)?.has(tag));
  assert.equal(f.service.replies(f.lead.thread!), undefined);
  assert.deepEqual(await f.invoke(target), {});
  assert.equal(f.responses.at(-1)?.state, 'picked');
  assert.equal(f.responses.at(-1)?.nonce, m.nonce);
  assert.equal(f.calls.length, 0);
});

test('M1.6 protects existing configs and expires without sending to an idle conversation', async (t) => {
  const f = fixture(t);
  writeFileSync(f.config, '{"agent-office-input-v1":{}}');
  assert.throws(() => f.bridge.install());
  assert.equal(readFileSync(f.config, 'utf8'), '{"agent-office-input-v1":{}}');
  writeFileSync(f.config, '[]');
  assert.throws(() => f.bridge.install());
  writeFileSync(f.config, '{}');
  f.bridge.install();
  const id = randomUUID();
  const expired = new Promise((resolve, reject) => {
    f.bridge.enqueue(id, 'test', resolve, 25).catch(reject);
  });
  assert.equal(await expired, 'expired');
  assert.deepEqual(await f.invoke(id), {});
});
