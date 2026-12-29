import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { serveOffice } from '../src/server/m1/host-server.js';
import { reconnect } from '../src/client/m1/reconnect.js';
import { createHash } from 'node:crypto';
import { combine, watchSources } from '../src/server/m1/discovery.js';
import { safeMessage, safeProse } from '../src/server/m1/detail.js';
import { mergeHistory, headline } from '../src/client/m1/activity.js';
import { threadViewer } from '../src/client/m1/thread.js';
import type { Activity } from '../src/shared/m1.js';
import type { Update, Request } from '../src/shared/m1.js';

test('M1.5 links only confirmed desktop threads, strips private identifiers and isolates manual control', () => {
  const worker: Activity = {
    id: 'desktop',
    root: 'desktop',
    provider: 'codex',
    source: 'codex',
    project: 'G:/app',
    thread: 'synthetic-private',
    name: 'dev',
    status: '执行工具',
    detail: '终端',
    at: Date.now(),
    live: true,
  };
  const team: Activity = {
    ...worker,
    source: 'swarm',
    name: 'api',
    project: 'G:/review/app',
    root: 'sw_example',
    id: 'sw_example-api',
    detail: '修复',
    at: worker.at - 1,
    thread: createHash('sha256').update(worker.thread!).digest('hex'),
  };
  const paired = combine([], [worker, team]);
  assert.equal(paired.length, 1);
  assert.equal(paired[0].name, 'api');
  assert.equal(paired[0].detail, '修复 · 终端');
  const [busy] = combine(
    [],
    [
      {
        ...worker,
        steps: Array.from({ length: 12 }, (_, i) => ({ kind: 'tool', at: worker.at - i, text: '执行代码' })),
      },
      { ...team, steps: [{ at: worker.at - 20, kind: 'task', text: '核对项目目录' }] },
    ],
  );
  assert.equal(busy.steps?.length, 12);
  assert.equal(headline(busy), '核对项目目录');
  assert.ok(!JSON.stringify(paired).includes(worker.thread!));
  assert.ok(!JSON.stringify(paired).includes(team.thread!));
  assert.equal(combine([], [worker, { ...team, thread: undefined }]).length, 2);
  assert.equal(combine([], [worker, { ...team, provider: 'agy' }]).length, 2);
  assert.equal(combine([], [{ ...team, at: 1 }]).length, 0);
  assert.equal(combine([], [worker, { ...team, at: 1 }]).length, 1);
  assert.equal(combine([], [{ ...worker, seat: 0 }])[0].seat, undefined);
  assert.equal(combine([{ ...worker, thread: undefined, seat: 1 }], [worker, team])[0].seat, 1);
});

test('M1.5 discovery is independent per source and does not overlap or leak source errors', async () => {
  let calls = 0;
  const watcher = watchSources([
    {
      name: 'slow',
      read: () => {
        calls++;
        return new Promise(() => {});
      },
    },
    {
      name: 'unavailable',
      read: async () => {
        throw Error('private data');
      },
    },
    {
      name: 'ok',
      read: async () => [
        { id: 'ok', name: 'sample', status: '处理中', provider: 'agy', detail: '活动', at: Date.now() },
      ],
    },
  ]);
  watcher.poll();
  watcher.poll();
  await new Promise((resolve) => setImmediate(resolve));
  const snapshot = watcher.snapshot([]);
  assert.deepEqual(snapshot.errors, ['unavailable']);
  assert.equal(snapshot.items[0].id, 'ok');
  assert.equal(calls, 1);
  watcher.close();
  assert.deepEqual(watcher.snapshot([]).items, []);
});

test('M1.5 keeps bounded local activity by member and project across repeated updates', () => {
  const item: Activity = {
    id: 'a',
    root: 'a',
    project: 'app',
    provider: 'codex',
    name: 'ui',
    detail: '摘要',
    status: '工作中',
    at: 0,
  };
  let history = item;
  for (let i = 0; i < 150; i++) {
    const next: Activity = { ...item, steps: [{ kind: 'file', at: i, text: 'a.ts' }] };
    history = mergeHistory(next, mergeHistory(next, history));
  }
  assert.equal(history.steps?.length, 120);
  assert.equal(history.steps?.[0].at, 149);
  assert.equal(history.steps?.at(-1)?.at, 30);
  assert.equal(mergeHistory({ ...item, id: 'other' }, history).steps, undefined);
  assert.equal(mergeHistory({ ...item, project: 'other' }, history).steps, undefined);
  assert.equal(
    headline({
      ...item,
      steps: [
        { kind: 'tool', text: '其他工具', at: 2 },
        { kind: 'file', text: 'a.ts', at: 1 },
      ],
    }),
    'a.ts',
  );
});

test('M1.5 filters sensitive material and commands out of summary text', () => {
  assert.equal(safeProse('任务已完成。'), '任务已完成。');
  assert.doesNotMatch(safeMessage('a '.repeat(3000) + 'password=private'), /private/);
  assert.equal(safeProse('正在运行 git checkout demo'), '');
  assert.equal(safeProse('password=private'), '');
  assert.doesNotMatch(safeProse('查看 C:\\temp\\private\\log.txt，检查 /home/private/file。'), /private/);
  assert.doesNotMatch(safeProse('日志 https://example.invalid/private 发送至 private@example.org'), /private/);
  assert.equal(safeProse('检查完成。~~~private'), '检查完成。');
});

test('M1.5 conversation retries after reconnect and coalesces updates during a read', (t) => {
  const elements = new Map();
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      getElementById(id: string) {
        if (!elements.has(id))
          elements.set(id, { setAttribute() {}, replaceChildren() {}, classList: { toggle() {} } });
        return elements.get(id);
      },
    },
  });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'document', saved);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const sent: Request[] = [];
  const viewer = threadViewer(
    (m) => sent.push(m),
    () => {},
  );
  const row: Activity = {
    id: 'one',
    root: 'one',
    provider: 'codex',
    name: 'dev',
    at: 1,
    status: '工作中',
    detail: '',
    readable: true,
  };
  const reply = (i: number) =>
    viewer.receive({ type: 'conversation', id: 'one', request: sent[i].request!, page: { messages: [] } });
  viewer.open(row);
  viewer.disconnected();
  reply(0);
  assert.equal(sent.length, 1);
  viewer.sync(row);
  assert.equal(sent.length, 2);
  viewer.sync({ ...row, at: 2 });
  viewer.sync({ ...row, at: 3 });
  assert.equal(sent.length, 2);
  reply(1);
  assert.equal(sent.length, 3);
  viewer.open({ ...row, id: 'two' });
  reply(2);
  assert.equal(sent.length, 4);
  assert.equal(elements.get('messages').textContent, '正在读取此会话…');
});

test('M1 reloading a reused port never transfers keyboard ownership to a same-name project', () => {
  const a = 'G:/one/项目';
  const b = 'G:/two/项目';
  assert.deepEqual(reconnect(a, b, 0), { type: 'reload' });
  assert.deepEqual(reconnect(undefined, b, -1), { type: 'enter' });
  assert.deepEqual(reconnect(a, a, 1), { type: 'acquire', i: 1 });
  for (const seat of [-1, 2, 5]) assert.deepEqual(reconnect(a, a, seat), { type: 'enter' });
});

test('M1 one-use login, exclusive local input and read-only external desks', { timeout: 15000 }, async (t) => {
  const project = mkdtempSync(path.join(tmpdir(), 'office-m1-test-'));
  const office = await serveOffice({ project, dataDir: project, port: 0, instance: 'test' });
  t.after(async () => {
    await office.close();
    rmSync(project, { recursive: true, force: true });
  });
  const origin = 'http://' + office.host;
  const key = new URL(office.login()).hash.substring(5);
  const sign = (from: string) => fetch(origin + '/api/link', { method: 'POST', body: key, headers: { origin: from } });
  assert.equal((await sign('https://example.invalid')).status, 403);
  const r = await sign(origin);
  assert.equal(r.status, 200);
  const cookie = r.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await sign(origin)).status, 401);
  const url = 'ws://' + office.host + '/ws';
  const bad = new WebSocket(url, { origin: 'https://example.invalid', headers: { cookie } });
  const [err] = await once(bad, 'error');
  assert.match(err.message, /401/);
  async function connect() {
    const ws = new WebSocket(url, { origin, headers: { cookie } });
    const seen: Update[] = [];
    ws.on('message', (data) => seen.push(JSON.parse(data.toString())));
    await once(ws, 'open');
    async function wait(match: (u: Update) => boolean) {
      for (let i = 0; i < 80; i++) {
        const item = seen.find(match);
        if (item) {
          seen.splice(0, seen.indexOf(item) + 1);
          return item;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw Error('Missing office response');
    }
    await wait((u) => u.type === 'init' && u.folder === project);
    return {
      ws,
      wait,
      send(m: Request) {
        ws.send(JSON.stringify(m));
      },
    };
  }
  const a = await connect(),
    b = await connect();
  const owned = (u: Update) => u.type === 'status' && u.i === 0 && u.seat.control === 'mine';
  a.send({ type: 'acquire', i: 0 });
  await a.wait(owned);
  b.send({ type: 'acquire', i: 0 });
  await b.wait((u) => u.type === 'notice' && u.message.includes('另一个窗口'));
  b.send({ type: 'input', i: 0, text: 'noop' });
  await b.wait((u) => u.type === 'notice' && u.message.includes('接管'));
  b.send({ type: 'input', i: 2, text: 'noop' });
  await b.wait((u) => u.type === 'notice' && u.message.includes('观测'));
  b.send({ type: 'acquire', i: 5, folder: project + '-untrusted' });
  await b.wait((u) => u.type === 'notice' && u.message.includes('项目工位'));
  b.send({ type: 'acquire', i: 5, folder: project });
  await b.wait((u) => u.type === 'status' && u.i === 5 && u.seat.control === 'mine');
  b.send({ type: 'release', i: 5 });
  b.send({ type: 'conversation', i: -1, id: 'unlisted', request: 1 });
  await b.wait((u) => u.type === 'conversation' && u.page.messages.length === 0 && !!u.error);
  a.send({ type: 'release', i: 0 });
  await a.wait((u) => u.type === 'status' && u.i === 0 && u.seat.control === 'free');
  b.send({ type: 'acquire', i: 0 });
  await b.wait(owned);
  await a.wait((u) => u.type === 'status' && u.i === 0 && u.seat.control === 'other');
  b.ws.close();
  await once(b.ws, 'close');
  await a.wait((u) => u.type === 'status' && u.i === 0 && u.seat.control === 'free');
  a.send({ type: 'acquire', i: 0 });
  await a.wait(owned);
  a.ws.close();
});
