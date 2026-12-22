import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { PROFILE_ERROR, PROFILE_LIMITS, jobOf, readWorkerProfile, workerNameKey } from '../src/shared/worker-profile.js';
import type { WorkerInfo } from '../src/shared/protocol.js';
import type { Worker, WorkerEvents } from '../src/server/workers/types.js';
import { checkedProfile, editProfile, hireProfile } from '../src/server/workers/profiles.js';
import { restoreWorkers, saveWorkers } from '../src/server/workers/persist.js';
import { tellWorker } from '../src/server/workers/messages.js';
import { findWorker, readHireRequest, workerRow } from '../src/server/office-workers.js';
import { formatWorker, parseArgs, TOOLS } from '../bin/office-workers.js';
import { workerHandlers } from '../src/server/ws/handlers/workers.js';
import type { Ctx } from '../src/server/office/context.js';
import type { Client } from '../src/server/office/client.js';
import { nativeFixture, tick } from './support/native-fixture.js';

const job = { jobTitle: '品質工程師', specialties: '繁體中文、かな、回歸測試', responsibilities: '檢查表單\n核對驗收項目' };
const selected = { name: '林芷晴', ...job };
const address = (id: string, name: string) => ({ id, name, kind: 'agent' } as WorkerInfo);

test('profiles preserve CJK spelling, reject invalid fields and count Unicode code points, not UTF-16 units', () => {
  assert.deepEqual(readWorkerProfile({ ...selected, name: ' 林芷晴　', responsibilities: '檢查表單\r\n核對驗收項目' }), selected);
  for (const name of ['王小明', '山田　さくら', '髙橋 𠮷郎', '佐々木・ケイ', 'リン', 'Save {0} $&', 'か\u3099く']) {
    assert.deepEqual(hireProfile([], 'agent', undefined, { name }), { name });
  }
  for (const [key, max] of Object.entries(PROFILE_LIMITS)) {
    const text = '𠮷'.repeat(max);
    assert.deepEqual(readWorkerProfile({ [key]: text }), { [key]: text });
    assert.equal(typeof readWorkerProfile({ [key]: text + '人' }), 'string');
  }
  assert.deepEqual(readWorkerProfile({ name: '　 ', jobTitle: ' ' }), {});
  for (const value of [[], 1, null, { bad: 'wrong' }, { model: 'x' }, { name: false }, { jobTitle: [] },
    { name: '' }, { name: '  ' }, { name: '🐚' }, { name: 'A 🐚' }, { name: ' \u200b' }, { name: '\ud800' },
    { name: '王\n明' }, { jobTitle: '假\u202e職' }, { specialties: '測試\u0000' }, { responsibilities: '\x1b[31m' }]) {
    assert.equal(typeof readWorkerProfile(value, true), 'string', JSON.stringify(value));
  }
  assert.equal(checkedProfile({ responsibilities: 'authorization: bearer test-fixture' }), PROFILE_ERROR.sensitive);
  assert.deepEqual(readWorkerProfile({ jobTitle: ' ', responsibilities: '' }, true), { jobTitle: '', responsibilities: '' });
});

test('automatic names, reserved names and AI lookup use the same comparison without changing display spelling', () => {
  const list = [address('01', 'ＰＩＸＥＬ'), address('02', 'Byte 🐚'), address('03', '林　文'), address('04', 'ガク')];
  assert.deepEqual(hireProfile(list, 'agent', undefined), { name: 'Nibble' });
  assert.deepEqual(hireProfile(list, 'shell', undefined), { name: 'Nibble 🐚' });
  assert.deepEqual(hireProfile(list, 'agent', 'issues'), { name: 'Issues agent' });
  assert.equal(hireProfile(list, 'shell', undefined, selected), PROFILE_ERROR.shell);
  for (const [key, index] of [['pixel', 0], ['Byte', 1], ['林   文', 2], ['ｶﾞｸ', 3], ['カ\u3099ク', 3]] as const) {
    assert.equal(findWorker(list, key), list[index]);
    assert.equal(hireProfile(list, 'agent', undefined, { name: key }), PROFILE_ERROR.duplicate);
  }
  for (const name of ['0000aabbccdd', '01', 'PR AGENT']) {
    assert.equal(hireProfile(list, 'agent', undefined, { name }), PROFILE_ERROR.reserved);
  }
  assert.equal(workerNameKey('佐々木'), '佐々木');
  assert.match(findWorker([...list, address('05', '林 文')], '林 文') as string, /use an id/);
  assert.equal(findWorker(list, '03'), list[2]);
});

test('CLI and MCP expose the same Unicode hire fields, job record and assignment purpose', t => {
  const { info } = nativeFixture(t);
  const args = parseArgs(['hire', '--name', selected.name, '--job-title', job.jobTitle, '--specialties', job.specialties,
    '--responsibilities', job.responsibilities, '--prompt', '校對']);
  assert.deepEqual(readHireRequest(args, ['codex-plus']), { prompt: '校對', profile: selected });
  assert.equal(readHireRequest({ prompt: '校對', profile: { id: 'new' } }, ['codex-plus']), PROFILE_ERROR.invalid);
  assert.equal(TOOLS.find((tool: { name: string }) => tool.name === 'hire_worker').inputSchema.properties.profile.properties.name.maxLength, 32);
  assert.deepEqual(parseArgs(['tell', '林芷晴', '--task']), { cmd: 'tell', worker: '林芷晴', purpose: 'task' });
  const row = workerRow({ ...info, ...selected }, { pulls: [], tasks: [] }, info.id);
  assert.deepEqual(jobOf(row), job);
  assert.equal(row.you, true);
  assert.match(formatWorker(row), /林芷晴.*品質工程師.*繁體中文.*檢查表單 核對驗收項目/u);
});

test('rename keeps the live turn, review, queued prompt, permission, session and every non-profile field unchanged', async t => {
  const { info, worker, ctx, rpc, desk, dir } = nativeFixture(t);
  const file = path.join(dir, 'workers.json');
  const updates: WorkerInfo[] = [];
  ctx.persist = () => saveWorkers(file, [worker], false);
  Object.assign(ctx, { events: { update(update, only) { assert.equal(only, true); updates.push(update); } } as WorkerEvents });
  await desk.start('原始工作');
  await tick();
  assert.equal(desk.prompt('下一件工作'), undefined);
  rpc.send('item/commandExecution/requestApproval', { itemId: 'id', command: 'echo TEST' }, 91);
  assert.equal(info.status, 'needs_input');
  const review = desk.reviews.list()[0].key;
  info.viewers = ['Ada'];
  info.viewerIds = ['view1'];
  info.title = 'terminal process title';
  info.task = { name: '工作', summary: '原始內容' };
  const original = structuredClone(info);
  const count = rpc.requests.length;
  assert.equal(editProfile(ctx, info.id, selected, 0), undefined);
  assert.deepEqual(info, { ...original, ...selected, profileRevision: 1 });
  assert.deepEqual(updates, [info]);
  assert.equal(worker.info, info);
  assert.equal(worker.native, desk);
  assert.equal(desk.reviews.list()[0].key, review);
  assert.equal(rpc.requests.length, count);
  assert.deepEqual(worker.nativeQueue, ['下一件工作']);
  assert.equal(editProfile(ctx, info.id, { name: '過期資料' }, 0), PROFILE_ERROR.stale);
  assert.equal(editProfile(ctx, info.id, { name: '山田櫻' }, 1), undefined);
  assert.deepEqual(jobOf(info), job);
  assert.equal(editProfile(ctx, info.id, { specialties: '' }, 2), undefined);
  assert.equal(Object.hasOwn(info, 'specialties'), false);
  assert.equal(rpc.answers.length, 0);
  assert.equal(rpc.requests.length, count);
  await desk.command({ action: 'review', worker: info.id, key: review, decision: 'decline' });
  rpc.finish();
  await tick();
  assert.equal(info.status, 'working');
  assert.equal(rpc.calls('turn/start').length, 2);
  const next = rpc.calls('turn/start')[1];
  assert.equal(next.threadId, original.sessionId);
  assert.equal(next.input[0].text, '下一件工作');
  assert.equal(next.additionalContext.office_profile.kind, 'untrusted');
  assert.deepEqual(JSON.parse(next.additionalContext.office_profile.value), { id: info.id, name: '山田櫻', ...jobOf(info) });
  rpc.finish();
  assert.equal(info.status, 'done');
  assert.equal(rpc.calls('turn/interrupt').length, 0);
  assert.equal(rpc.calls('thread/settings/update').length, 0);
});

test('failed writes and invalid edits do not change or broadcast profile, ID, owner or connection', t => {
  const { ctx, worker, info } = nativeFixture(t);
  worker.owner = 'owner';
  info.jobTitle = '原職';
  const snapshot = structuredClone(info);
  let saves = 0;
  ctx.persist = () => { saves++; return false; };
  Object.assign(ctx, { events: { update() { assert.fail('must not announce an unsaved edit'); } } });
  for (const field of ['id', 'provider', 'sessionId', 'title', 'model', 'effort', 'native', 'status', 'owner', 'permission', '__proto__']) {
    assert.equal(editProfile(ctx, info.id, { name: '任意', [field]: 'no' }, 0), PROFILE_ERROR.invalid);
  }
  assert.equal(editProfile(ctx, info.id, {}, 0), PROFILE_ERROR.invalid);
  assert.equal(editProfile(ctx, info.id, { name: info.name }, 0), undefined);
  assert.equal(saves, 0);
  assert.match(editProfile(ctx, info.id, selected, 0)!, /save worker/);
  assert.equal(saves, 1);
  assert.deepEqual(info, snapshot);
  assert.equal(worker.owner, 'owner');
  assert.equal(worker.info, info);
});

test('legacy records remain readable and later profile edits survive restart, including an offline desk', t => {
  const { info, ctx, dir } = nativeFixture(t);
  const file = path.join(dir, 'workers.json');
  const old = { ...info, native: { phase: 'released', permission: 'read-only' }, sessionId: randomUUID(), title: 'session window', model: 'office-test-alpha' };
  writeFileSync(file, JSON.stringify([old]));
  const entries = new Map<string, Worker>();
  function restore() {
    entries.clear();
    restoreWorkers(file, entries, 'codex-plus', () => false);
    return entries.get(info.id)!.info;
  }
  assert.equal(restore().name, old.name);
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify([old]));
  Object.assign(ctx, { workers: entries, events: { update() {} }, persist: () => saveWorkers(file, entries.values(), true) });
  assert.equal(editProfile(ctx, info.id, selected, 0), undefined);
  const restored = restore();
  assert.equal(restored.id, old.id);
  assert.equal(restored.title, old.title);
  assert.equal(restored.sessionId, old.sessionId);
  assert.equal(restored.model, old.model);
  assert.equal(restored.status, 'offline');
  assert.equal(restored.native?.phase, 'released');
  assert.equal(restored.name, selected.name);
  assert.equal(restored.profileRevision, 1);
  assert.deepEqual(jobOf(restored), job);
});

test('profile messages only mutate an authorized desk on this floor and acknowledge just the requesting socket', () => {
  const w = address('0123456789ab', '晴');
  const sent: unknown[] = [];
  const changes: unknown[] = [];
  const warnings: string[] = [];
  const floor = { workers: {
    ownerOf: () => 'owner', get: (id: string) => id === w.id ? w : undefined,
    editProfile: (...params: unknown[]) => { changes.push(params); },
  } };
  const c = { admin: false, accountId: 'other' } as Client;
  const ctx = { floorOf: () => floor, warn: (_: Client, error: string) => warnings.push(error),
    sendTo: (to: Client, msg: unknown) => { assert.equal(to, c); sent.push(msg); } } as unknown as Ctx;
  const msg = { t: 'worker.profile', workerId: w.id, requestId: randomUUID(), profile: selected, revision: 4 } as const;
  workerHandlers['worker.profile'](ctx, c, msg);
  assert.equal(warnings[0], PROFILE_ERROR.forbidden);
  c.accountId = 'owner';
  workerHandlers['worker.profile'](ctx, c, { ...msg, workerId: 'other-floor' });
  assert.equal(changes.length, 0);
  workerHandlers['worker.profile'](ctx, c, msg);
  assert.deepEqual(changes, [[w.id, selected, 4]]);
  assert.deepEqual(sent, [false, false, true].map(saved => ({ t: 'worker.receipt', requestId: msg.requestId, saved })));
});

test('AI handoffs resolve current names, label the sender, and never answer approvals or feed a shell', () => {
  const sender = address('01', '周可');
  const target = address('02', '廣瀬　あい');
  const commands: string[][] = [];
  const shell = { ...address('03', 'Bolt 🐚'), kind: 'shell' as const };
  const workers = { list: () => [sender, target, shell], prompt: (...p: string[]) => { commands.push(p); }, resume: () => assert.fail('no resume') };
  const send = (worker: string, prompt = '請核對表單') => tellWorker(workers, sender, { worker, prompt, purpose: 'task' });
  for (const key of ['周可', 'Bolt', '未雇用']) assert.ok('error' in send(key));
  target.status = 'needs_input';
  assert.ok('error' in send('廣瀬 あい'));
  target.status = 'working';
  assert.ok('error' in send(target.name, 'echo \u001b[0m'));
  assert.ok('error' in send(target.name, 'a'.repeat(20001)));
  assert.equal(commands.length, 0);
  assert.ok('target' in send('廣瀬 あい'));
  target.name = '謝采玲';
  assert.ok('error' in send('廣瀬 あい'));
  assert.ok('target' in send('謝采玲'));
  assert.ok('target' in send(target.id));
  assert.equal(commands.length, 3);
  for (const [id, prompt, by, workerId] of commands) {
    assert.equal(id, target.id);
    assert.match(prompt, /周可.*01.*\n請核對表單/u);
    assert.equal(by, sender.name);
    assert.equal(workerId, sender.id);
  }
});
