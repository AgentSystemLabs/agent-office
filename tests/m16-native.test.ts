import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { WebSocketServer } from 'ws';
import { activeTurn, codexOnline, deliverCodex, inspectCodex, wakeCodex } from '../src/server/discovery/native-codex.js';

const target = '12345678-1234-7123-8123-abcdef123456';
const other = '12345678-1234-7123-8123-abcdef123457';
const text = '--resume & "$(ignored)"\n精确发送';

function isolate(t: TestContext) {
  const bin = mkdtempSync(path.join(tmpdir(), 'native-codex-'));
  const file = path.join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex');
  writeFileSync(file, '', { mode: 0o700 });
  const original = process.env.PATH;
  process.env.PATH = bin;
  t.after(() => {
    process.env.PATH = original;
    rmSync(bin, { recursive: true, force: true });
  });
  return file;
}

test('native queue passes one exact UUID and a literal argument to the existing daemon, never retries', async t => {
  const file = isolate(t);
  const calls: unknown[] = [];
  let ack = 'Queued message item-1 for thread ' + target + '.\n';
  let error: Error | null = null;
  let stderr = '';
  t.mock.method(childProcess, 'execFile', (program, args, options, done) => {
    calls.push([program, args, options.shell, options.env.AGENT_OFFICE_PASSWORD]);
    done(error, ack, stderr);
  });
  const unexpected = t.mock.method(childProcess, 'spawn', () => { throw Error('no proxy'); });
  assert.equal(await deliverCodex(target, text), 'queued');
  assert.deepEqual(calls, [[file, ['queue', '--remote', 'unix://', '--thread', target, '--message=' + text], undefined, undefined]]);
  const addressed = 'a'.repeat(256) + '字'.repeat(4000);
  assert.equal(await deliverCodex(target, addressed), 'queued');
  assert.deepEqual(calls[1], [file, ['queue', '--remote', 'unix://', '--thread', target, '--message=' + addressed], undefined, undefined]);
  ack = 'Queued message item-2 for thread ' + other + '.';
  assert.equal(await deliverCodex(target, text), 'unknown');
  error = Error('lost after sending');
  assert.equal(await deliverCodex(target, text), 'unknown');
  stderr = 'direct app-server input is not allowed for multi-agent v2 sub-agents';
  assert.equal(await deliverCodex(target, text), 'failed');
  assert.equal(await deliverCodex('same title', text), 'failed');
  assert.equal(await deliverCodex(target, ' '), 'failed');
  assert.equal(await deliverCodex(target, 'bad\0input'), 'failed');
  assert.equal(await deliverCodex(target, addressed + 'x'), 'failed');
  assert.equal(await deliverCodex(target, text, ''), 'failed');
  assert.equal(await activeTurn('not a uuid'), undefined);
  assert.equal(calls.length, 5);
  assert.equal(unexpected.mock.callCount(), 0);
});

async function proxy(t: TestContext) {
  const file = isolate(t);
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const launched: unknown[] = [];
  const queue = t.mock.method(childProcess, 'execFile', () => { throw Error('no queue fallback'); });
  t.mock.method(childProcess, 'spawn', (program, args, options) => {
    launched.push([program, args, options.shell]);
    const socket = connect(port, '127.0.0.1');
    return Object.assign(socket, { stdin: socket, stdout: socket, kill: () => socket.destroy() });
  });
  t.after(() => {
    assert.equal(queue.mock.callCount(), 0);
    for (const entry of launched) assert.deepEqual(entry, [file, ['app-server', 'proxy'], undefined]);
  });
  return server;
}

test('native steering checks the loaded thread and exact active turn without requesting conversation items', async t => {
  const server = await proxy(t);
  let mode = 'probe';
  const steers: { threadId: string }[] = [];
  server.on('connection', (ws, req) => {
    assert.equal(req.url, '/rpc');
    const probe = mode.startsWith('probe');
    let idForConnection: string;
    ws.on('message', raw => {
      const { method, id, params } = JSON.parse(raw.toString());
      if (probe) assert.ok(method === 'initialize' || method === 'initialized', 'probe must never inspect a thread');
      const reply = (result: object) => ws.send(JSON.stringify({ id, result }));
      switch (method) {
        case 'initialize':
          if (mode === 'probe-offline') return ws.terminate();
          return reply(mode === 'probe-malformed' ? {} : { userAgent: 'synthetic' });
        case 'initialized': return;
        case 'thread/loaded/list':
          if (mode === 'offline') return ws.terminate();
          if (mode === 'unloaded') return reply({ data: [other], nextCursor: null });
          if (!params.cursor) return reply({ data: [], nextCursor: 'page2' });
          assert.equal(params.cursor, 'page2');
          return reply({ data: [other, target], nextCursor: null });
        case 'thread/read': {
          assert.equal(params.includeTurns, false);
          idForConnection = params.threadId;
          if (mode === 'error-child') return ws.send(JSON.stringify({ id, error: { code: -32603 } }));
          const child = mode.endsWith('child');
          const direct = child && mode !== 'child' ? true : undefined;
          return reply({ thread: {
            id: mode === 'wrong' ? other : idForConnection,
            ephemeral: mode === 'missing-flag-child' ? undefined : mode === 'ephemeral-child',
            status: { type: mode === 'idle' ? 'idle' : mode === 'unloaded-child' ? 'notLoaded' : 'active' },
            canAcceptDirectInput: mode.startsWith('blocked') ? false : mode === 'unknown-child' ? null : direct,
            parentThreadId: child ? other : null,
            source: child || mode === 'subagent'
              ? { subAgent: { thread_spawn: { parent_thread_id: mode === 'conflict-child' ? target : other } } }
              : 'vscode',
          } });
        }
        case 'thread/turns/list':
          assert.deepEqual(params, { threadId: idForConnection, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' });
          return reply({ data: [{ id: 'turn-' + idForConnection, status: mode === 'done' ? 'completed' : 'inProgress' }] });
        case 'turn/steer':
          steers.push(params);
          assert.equal(params.threadId, idForConnection);
          assert.equal(params.expectedTurnId, 'turn-' + idForConnection);
          if (mode === 'lost') return ws.terminate();
          if (mode === 'rejected') return ws.send(JSON.stringify({ id, error: { code: -32602, message: 'turn changed' } }));
          if (mode === 'internal') return ws.send(JSON.stringify({ id, error: { code: -32603, message: 'internal' } }));
          return reply({ turnId: mode === 'ambiguous' ? 'unknown' : params.expectedTurnId });
        default: assert.fail('unexpected method ' + method);
      }
    });
  });
  assert.equal(await codexOnline(), true);
  mode = 'probe-offline';
  assert.equal(await codexOnline(), false);
  mode = 'probe-malformed';
  assert.equal(await codexOnline(), false);
  mode = 'active';
  const expected = 'turn-' + target;
  assert.equal(await activeTurn(target), expected);
  assert.deepEqual(await Promise.all([
    deliverCodex(target, text, expected),
    deliverCodex(other, 'other text', 'turn-' + other),
  ]), ['accepted', 'accepted']);
  assert.deepEqual(steers.find(s => s.threadId === target), {
    threadId: target, expectedTurnId: expected, input: [{ type: 'text', text }],
  });
  assert.equal(await deliverCodex(target, text, 'previous'), 'failed');
  for (mode of ['offline', 'unloaded', 'wrong', 'idle', 'blocked', 'child', 'subagent', 'done'])
    assert.equal(await deliverCodex(target, text, expected), 'failed', mode);
  assert.equal(steers.length, 2);
  mode = 'rejected';
  assert.equal(await deliverCodex(target, text, expected), 'failed');
  for (mode of ['lost', 'ambiguous', 'internal'])
    assert.equal(await deliverCodex(target, text, expected), 'unknown', mode);
  assert.equal(steers.length, 6);
  mode = 'writable-child';
  assert.deepEqual(await inspectCodex(target, other), { state: 'active', direct: true, turn: expected });
  assert.equal(await deliverCodex(target, text, expected, other), 'accepted');
  assert.equal(await deliverCodex(target, text, 'previous', other), 'failed');
  assert.equal(await deliverCodex(target, text, undefined, other), 'failed');
  for (const parent of [undefined, target, 'wrong', '12345678-1234-7123-8123-abcdef123458']) {
    assert.deepEqual(await inspectCodex(target, parent), { state: 'restricted' });
    assert.equal(await deliverCodex(target, text, expected, parent), 'failed');
  }
  for (mode of ['active', 'blocked-child', 'child', 'unknown-child', 'conflict-child', 'missing-flag-child',
    'ephemeral-child', 'error-child', 'unloaded-child', 'unloaded']) {
    const state = mode === 'error-child' ? 'offline' : mode.startsWith('unloaded') ? 'unloaded' : 'restricted';
    assert.deepEqual(await inspectCodex(target, other), { state }, mode);
    assert.equal(await deliverCodex(target, text, expected, other), 'failed', mode);
  }
  assert.equal(steers.length, 7);
});

test('wake rechecks an explicitly writable idle thread and never resumes, steers or retries it', async t => {
  const server = await proxy(t);
  let mode = 'idle';
  let starts = 0;
  let connections = 0;
  server.on('connection', ws => {
    connections++;
    ws.on('message', raw => {
      const { method, id, params } = JSON.parse(raw.toString());
      const reply = (result: object) => ws.send(JSON.stringify({ id, result }));
      switch (method) {
        case 'initialize':
          assert.equal(params.capabilities.experimentalApi, true);
          return reply({ userAgent: 'synthetic' });
        case 'initialized': return;
        case 'thread/loaded/list':
          if (mode === 'offline') return ws.terminate();
          return reply({ data: mode === 'unloaded' ? [other] : [target], nextCursor: null });
        case 'thread/read':
          assert.notEqual(mode, 'unloaded');
          assert.deepEqual(params, { threadId: target, includeTurns: false });
          return reply({ thread: {
            id: mode === 'wrong' ? other : target,
            ephemeral: mode === 'ephemeral',
            status: { type: ['active', 'notLoaded', 'systemError'].includes(mode) ? mode : 'idle' },
            canAcceptDirectInput: mode.startsWith('absent') ? undefined : mode === 'unknown' ? null : !mode.startsWith('denied'),
            parentThreadId: mode.endsWith('child') ? other : null,
          } });
        case 'turn/start':
          starts++;
          assert.deepEqual(params, { threadId: target, input: [{ type: 'text', text }] });
          if (mode === 'lost') return ws.terminate();
          if (mode === 'rejected') return ws.send(JSON.stringify({ id, error: { code: -32600 } }));
          if (mode === 'internal') return ws.send(JSON.stringify({ id, error: { code: -32603 } }));
          return reply({ turn: { id: mode === 'malformed' ? '' : 'turn-1', status: 'inProgress' } });
        default: assert.fail('unexpected method ' + method);
      }
    });
  });
  assert.equal(await wakeCodex('invalid', text), 'failed');
  for (const invalid of [' ', 'bad\0input', 'bad\x1binput', 'a'.repeat(4257)])
    assert.equal(await wakeCodex(target, invalid), 'failed');
  assert.equal(connections, 0);
  assert.deepEqual(await inspectCodex(target), { state: 'idle', direct: true });
  mode = 'active';
  assert.equal(await wakeCodex(target, text), 'failed');
  for (mode of ['unloaded', 'notLoaded', 'offline', 'wrong', 'ephemeral', 'denied', 'absent', 'absent-child', 'unknown', 'systemError']) {
    const state = mode === 'notLoaded' ? 'unloaded' : ['unloaded', 'offline'].includes(mode) ? mode : 'restricted';
    assert.deepEqual(await inspectCodex(target), { state }, mode);
    assert.equal(await wakeCodex(target, text), 'failed', mode);
  }
  mode = 'idle';
  assert.equal(await deliverCodex(target, text, 'stale-turn'), 'failed');
  assert.equal(starts, 0);
  assert.equal(await wakeCodex(target, text), 'accepted');
  mode = 'child';
  assert.deepEqual(await inspectCodex(target, other), { state: 'idle', direct: true });
  assert.equal(await wakeCodex(target, text), 'failed');
  assert.equal(await wakeCodex(target, text, other), 'accepted');
  for (mode of ['denied-child', 'absent-child', 'unloaded', 'offline'])
    assert.equal(await wakeCodex(target, text, other), 'failed', mode);
  mode = 'rejected';
  assert.equal(await wakeCodex(target, text), 'failed');
  for (mode of ['lost', 'malformed', 'internal'])
    assert.equal(await wakeCodex(target, text), 'unknown', mode);
  assert.equal(starts, 6);
});
