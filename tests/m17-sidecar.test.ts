import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { antigravitySidecar } from '../src/server/m1/sidecar.js';

const pipe = (channel: string) => process.platform === 'win32' ? '\\\\.\\pipe\\office-' + channel : '/tmp/office-' + channel;

function fixture(t: TestContext, shim = false) {
  const root = mkdtempSync(path.join(tmpdir(), 'office sidecar '));
  const dir = path.join(root, 'config');
  const folder = path.join(dir, 'sidecars', 'agent-office-v1');
  const data = path.join(root, 'antigravity', 'sidecar_data', 'agent-office-v1', 'data');
  const endpoint = path.join(data, 'office.json');
  const office = antigravitySidecar(dir);
  const config = path.join(folder, 'sidecar.json');
  const script = path.join(folder, 'sidecar-agent.mjs');
  const calls = path.join(root, 'calls');
  const log: string[] = [];
  mkdirSync(data, { recursive: true });
  mkdirSync(dir);
  writeFileSync(calls, '');
  const cli = path.join(root, shim ? 'language_server_windows_x64.exe' : process.platform === 'win32' ? 'agentapi.exe' : 'agentapi');
  writeFileSync(cli, '', { mode: 0o700 });
  const wrapper = path.join(root, 'agentapi.bat');
  if (shim) writeFileSync(wrapper, '@echo off\r\n@"' + cli + '" agentapi %*\r\n');
  const mock = path.join(root, 'mock.mjs');
  // The installed .mjs runs out of process with only a fake agentapi on PATH.
  writeFileSync(mock, [
    "import cp from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "import { appendFileSync } from 'node:fs';",
    "import { createHash } from 'node:crypto';",
    "import assert from 'node:assert/strict';",
    "cp.spawnSync = (file, args, opts) => {",
    "  assert.equal(file, process.env.CLI);",
    "  if (process.env.SHIM) assert.equal(args.shift(), 'agentapi');",
    "  assert.ok(!opts.shell);",
    "  if (args.length === 2) {",
    "    assert.deepEqual(args, ['send-message', '--help']);",
    "    return { status: 0, stdout: process.env.USAGE, stderr: '' };",
    "  }",
    "  assert.deepEqual(args, ['--help']);",
    "  return { status: 0, stdout: process.env.HELP, stderr: 'private' };",
    "};",
    "cp.execFile = (file, args, opts, done) => {",
    "  assert.equal(file, process.env.CLI);",
    "  if (process.env.SHIM) assert.equal(args.shift(), 'agentapi');",
    "  assert.ok(!opts.shell);",
    "  assert.ok(opts.maxBuffer <= 65536);",
    "  const hash = createHash('sha256').update(JSON.stringify(args)).digest('hex');",
    "  appendFileSync(process.env.CALLS, hash + '\\n');",
    "  const [, , recipientId, content] = args;",
    "  const result = { response: { sendMessage: { recipientId, content } } };",
    "  if (content === 'deny') result.error = 'not allowed';",
    "  if (content === 'wrong') result.response.sendMessage.recipientId = 'another';",
    "  if (content === 'stall') return;",
    "  setImmediate(() => done(null, content === 'lost' ? '' : JSON.stringify(result)));",
    "};",
    "syncBuiltinESMExports();",
  ].join('\n'));
  const children: ReturnType<typeof spawn>[] = [];
  function start(help = 'Commands: send-message, list-conversations. Private details', usage = '[--as-user [--model=<...>]]') {
    const { command, args } = JSON.parse(readFileSync(config, 'utf8'));
    const child = spawn(command, ['--import', pathToFileURL(mock).href, ...args], {
      cwd: folder,
      windowsHide: true,
      env: {
        SystemRoot: process.env.SystemRoot,
        PATH: root,
        ANTIGRAVITY_EXECUTABLE_DATA_DIR: data,
        HELP: help,
        USAGE: usage,
        CLI: cli,
        SHIM: shim ? 'yes' : '',
        CALLS: calls,
      },
    });
    children.push(child);
    child.stdout.on('data', (chunk) => log.push(String(chunk)));
    child.stderr.on('data', (chunk) => log.push(String(chunk)));
    return child;
  }
  t.after(async () => {
    office.close();
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      child.kill();
      await once(child, 'close');
    }
    rmSync(root, { recursive: true, force: true });
  });
  const sent = () => readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  return { office, dir, config, script, endpoint, log, start, sent, wrapper };
}

async function until(predicate: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (predicate()) return;
    await sleep(20);
  }
  assert.fail('sidecar fixture did not reach the expected state');
}

test('M1.7 installs an inert sidecar, preserves other config and never overwrites changed files', (t) => {
  const { office, dir, script, config } = fixture(t);
  const user = path.join(dir, 'config.json');
  writeFileSync(user, '{"preserve":true}');
  assert.equal(office.installed(), false);
  assert.equal(office.online(), false);
  office.install();
  office.install();
  assert.equal(office.installed(), true);
  assert.equal(office.online(), false);
  assert.equal(readFileSync(user, 'utf8'), '{"preserve":true}');
  assert.deepEqual(readdirSync(dir).sort(), ['config.json', 'sidecars']);
  const definition = JSON.parse(readFileSync(config, 'utf8'));
  assert.equal(definition.command, process.execPath);
  assert.deepEqual(definition.args, [script]);
  assert.equal(definition.agent_permissions, undefined);
  writeFileSync(script, 'manual changes');
  assert.equal(office.installed(), false);
  assert.throws(office.install);
  assert.equal(readFileSync(script, 'utf8'), 'manual changes');
});

test('M1.7 cannot announce online without the App CLI advertising send-message', async (t) => {
  const { office, start, sent, log } = fixture(t);
  office.install();
  const [code] = await once(start('other-command no-send-message private'), 'close');
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(log.join('')), { commands: [] });
  assert.equal(office.online(), false);
  log.length = 0;
  assert.equal((await once(start('send-message get-conversation-metadata', 'no --as-user-here'), 'close'))[0], 0);
  assert.deepEqual(JSON.parse(log.join('')), { commands: ['send-message'] });
  assert.equal(office.online(), false);
  assert.equal(await office.send(randomUUID(), 'no route'), 'failed');
  assert.deepEqual(sent(), []);
});

test('M1.7 accepts only a literal Windows agentapi forwarder and never starts a shell',
  { skip: process.platform !== 'win32' }, async (t) => {
    const { office, start, sent, wrapper } = fixture(t, true);
    office.install();
    const original = readFileSync(wrapper, 'utf8');
    writeFileSync(wrapper, original + 'echo unexpected\r\n');
    assert.equal((await once(start(), 'close'))[0], 0);
    assert.equal(office.online(), false);
    writeFileSync(wrapper, original);
    start();
    await until(office.online);
    const id = randomUUID();
    const text = '" & | ^ %PATH% !name!\n多行文字';
    assert.equal(await office.send(id, text), 'accepted');
    assert.deepEqual(sent(), [createHash('sha256').update(JSON.stringify(['send-message', '--as-user', id, text])).digest('hex')]);
  });

test('M1.7 a reused pipe without the Sidecar proof cannot receive a prompt', async (t) => {
  const { office, endpoint } = fixture(t);
  office.install();
  const channel = randomUUID();
  const client = randomUUID();
  writeFileSync(endpoint, JSON.stringify({ channel, client, server: randomUUID() }), { mode: 0o600 });
  let input = '';
  const impostor = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk) => {
      input += chunk;
      socket.write(randomUUID() + '\n');
    });
  });
  t.after(() => { impostor.close(); });
  impostor.listen(pipe(channel));
  await once(impostor, 'listening');
  assert.equal(office.online(), false);
  await until(() => !!input);
  assert.equal(await office.send(randomUUID(), 'private message'), 'failed');
  office.close();
  assert.equal(input, client + '\n');
});

test('M1.7 authenticates IPC, sends one literal argv to the selected conversation and never retries', async (t) => {
  const { office, start, endpoint, sent, log, script } = fixture(t);
  office.install();
  const child = start();
  await until(office.online);
  assert.deepEqual(JSON.parse(log.join('')), { commands: ['send-message', 'list-conversations', '--as-user'] });
  const ticket = readFileSync(endpoint, 'utf8');
  const { channel } = JSON.parse(ticket);
  const socket = createConnection(pipe(channel));
  socket.on('error', () => {});
  const dropped = new Promise((resolve) => socket.once('close', resolve));
  socket.write(randomUUID() + '\n');
  await dropped;
  const id = randomUUID();
  const other = randomUUID();
  const text = '精确会话\n" & $PATH --help %PATH% ' + '字'.repeat(4300);
  const digest = (thread: string, input: string) =>
    createHash('sha256').update(JSON.stringify(['send-message', '--as-user', thread, input])).digest('hex');
  assert.equal(await office.send('other', text), 'failed');
  assert.equal(await office.send(id, 'bad\0input'), 'failed');
  assert.equal(await office.send(id, '字'.repeat(4353)), 'failed');
  assert.equal(await office.send(id, text), 'accepted');
  assert.equal(await office.send(other, 'deny'), 'failed');
  assert.equal(await office.send(other, 'lost'), 'unknown');
  assert.equal(await office.send(other, 'wrong'), 'unknown');
  const expected = [digest(id, text), digest(other, 'deny'), digest(other, 'lost'), digest(other, 'wrong')];
  assert.deepEqual(sent(), expected);
  assert.equal(readFileSync(endpoint, 'utf8'), ticket);
  assert.ok(!log.join('').includes('精确会话'));
  const pending = office.send(id, 'stall');
  await until(() => sent().length === expected.length + 1);
  assert.equal(await office.send(id, 'duplicate'), 'failed');
  child.kill();
  assert.equal(await pending, 'unknown');
  assert.equal(office.online(), false);
  start();
  await until(office.online);
  assert.deepEqual(sent(), [...expected, digest(id, 'stall')]);
  writeFileSync(script, 'changed');
  assert.equal(await office.send(id, text), 'failed');
  assert.equal(office.online(), false);
  office.close();
  assert.equal(await office.send(id, text), 'failed');
});
