import assert from 'node:assert/strict';
import { exec, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createEvents } from '../src/server/m1/events/index.js';

function setup(t: TestContext) {
  const parent = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'M1 hooks ')));
  const dir = path.join(parent, '项目 A');
  mkdirSync(dir);
  const events = createEvents(dir, path.join(parent, 'office'));
  t.after(() => {
    events.close();
    rmSync(parent, { recursive: true, force: true });
  });
  return { parent, dir, events };
}

function config(dir: string, codex: boolean) {
  const content = JSON.parse(readFileSync(path.join(dir, codex ? '.codex' : '.agents', 'hooks.json'), 'utf8'));
  return codex ? content.hooks : content['office-m1'];
}

async function fire(dir: string, input: Record<string, unknown>, env = {}) {
  const codex = !!input.hook_event_name;
  const rule = config(dir, codex)[String(input.hook_event_name || input.hookEventName)][0];
  const command = (rule.hooks?.[0] || rule).command;
  await new Promise<void>((resolve, reject) => {
    const options = { cwd: dir, env: { ...process.env, ...env }, windowsHide: true, timeout: 30_000 };
    function done(error: Error | null, stdout: string, stderr: string) {
      if (error) return reject(error);
      if (stdout.trim() !== '{}') return reject(Error('Unexpected hook output: ' + stderr));
      resolve();
    }
    const proc = codex && process.platform === 'win32'
      ? execFile('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options, done)
      : exec(command, options, done);
    proc.stdin!.on('error', reject);
    proc.stdin!.end(JSON.stringify(input));
  });
}

test('explicit hook installation preserves existing config and rejects a linked config directory', t => {
  const { parent, dir, events } = setup(t);
  mkdirSync(path.join(dir, '.codex'));
  const file = path.join(dir, '.codex', 'hooks.json');
  writeFileSync(file, 'untouched');
  assert.equal(events.install('codex'), 'exists');
  assert.equal(readFileSync(file, 'utf8'), 'untouched');
  const sample = path.join(parent, 'office', 'codex-hooks.json');
  assert.match(JSON.parse(readFileSync(sample, 'utf8')).hooks.SessionStart[0].hooks[0].command, /hook\.(js|ts)/);
  writeFileSync(sample, 'also untouched');
  assert.equal(events.install('codex'), 'exists');
  assert.equal(readFileSync(sample, 'utf8'), 'also untouched');
  const elsewhere = path.join(parent, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, path.join(dir, '.agents'), 'junction');
  assert.throws(() => events.install('agy'), /普通目录/);
});

test('native command hooks isolate root, children, external sessions and other projects', async t => {
  const { parent, dir, events } = setup(t);
  assert.deepEqual(events.snapshot(), []);
  assert.equal(events.install('codex'), 'created');
  assert.equal(events.install('codex'), 'installed');
  assert.equal(events.install('agy'), 'created');
  const codex = events.launch('codex', 0);
  const agy = events.launch('agy', 1);
  assert.deepEqual(agy.args, ['--no-server']);
  const session = { session_id: 'private-root', cwd: dir, hook_event_name: 'SessionStart', prompt: 'secret' };
  await fire(dir, session, codex.env);
  const root = events.snapshot()[0];
  assert.equal(root?.seat, 0);
  assert.equal(root.id, root.root);
  await fire(dir, { ...session, hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'private-child',
    tool_input: { command: 'secret' } }, codex.env);
  const child = events.snapshot()[0];
  assert.equal(child.root, root.root);
  assert.notEqual(child.id, root.id);
  assert.equal(child.seat, undefined);
  assert.match(child.detail, /Bash/);
  const a = { conversationId: 'private-agy', workspacePaths: [dir], hookEventName: 'SessionStart' };
  await fire(dir, a, agy.env);
  await fire(dir, { ...a, rootConversationId: a.conversationId, hookEventName: 'PostToolUse',
    toolCall: { name: 'read_file', args: 'secret' } }, agy.env);
  const agyRoot = events.snapshot()[0];
  assert.equal(agyRoot.seat, 1);
  assert.match(agyRoot.detail, /read_file/);
  const sub = { ...a, conversationId: 'private-agy-child' };
  await fire(dir, { ...sub, rootConversationId: a.conversationId }, agy.env);
  assert.equal(events.snapshot()[0].root, agyRoot.root);
  await fire(dir, { ...sub, hookEventName: 'PostToolUse', toolCall: { name: 'secret' }, error: 'secret' }, agy.env);
  const agyChild = events.snapshot()[0];
  assert.equal(agyChild.root, agyRoot.root);
  assert.equal(agyChild.status, '工具失败');
  assert.notEqual(agyChild.id, agyRoot.id);
  assert.equal(agyChild.seat, undefined);
  await fire(dir, { ...a, conversationId: 'private-external' });
  assert.equal(events.snapshot()[0].seat, undefined);
  await fire(dir, { ...a, workspacePaths: [dir, parent], conversationId: 'elsewhere' }, agy.env);
  await fire(dir, { ...a, cwd: parent, conversationId: 'elsewhere' }, agy.env);
  assert.equal(events.snapshot().length, 5);
  assert.doesNotMatch(JSON.stringify(events.snapshot()), /private|secret/);
  assert.doesNotThrow(() => events.launch('agy', 5));
  for (const invalid of [-1, 1.5, 512]) assert.throws(() => events.launch('agy', invalid));
});

test('a new root takes over its own seat and late events from the previous root cannot reclaim it', async t => {
  const { dir, events } = setup(t);
  events.install('codex');
  const codex = events.launch('codex', 0);
  const a = { session_id: 'A', cwd: dir, hook_event_name: 'SessionStart' };
  const b = { ...a, session_id: 'B' };
  await fire(dir, a, codex.env);
  const old = events.snapshot()[0].id;
  await fire(dir, { ...a, hook_event_name: 'Stop' }, codex.env);
  await fire(dir, b, codex.env);
  await fire(dir, { ...b, hook_event_name: 'PreToolUse', tool_name: 'Bash' }, codex.env);
  await fire(dir, { ...a, hook_event_name: 'SessionEnd' }, codex.env);
  await fire(dir, { ...a, hook_event_name: 'SubagentStart', agent_id: 'old-child' }, codex.env);
  await fire(dir, a, codex.env);
  const rows = events.snapshot();
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].id, old);
  assert.equal(rows[0].seat, 0);
  assert.match(rows[0].detail, /Bash/);

  events.install('agy');
  const agy = events.launch('agy', 1);
  const session = { workspacePaths: [dir], conversationId: 'A', hookEventName: 'SessionStart' };
  await fire(dir, { ...session, rootConversationId: 'A' }, agy.env);
  assert.equal(events.snapshot()[0].seat, 1);
  await fire(dir, { ...session, conversationId: 'child', rootConversationId: 'A' }, agy.env);
  await fire(dir, { ...session, conversationId: 'B' }, agy.env);
  assert.equal(events.snapshot().some(row => row.seat === 1), false);
  assert.equal(events.snapshot()[0].status, '未关联');
  await fire(dir, { ...session, conversationId: 'B', rootConversationId: 'B', hookEventName: 'PreInvocation' }, agy.env);
  assert.equal(events.snapshot()[0].seat, 1);
  const current = events.snapshot()[0].id;
  await fire(dir, { ...session, conversationId: 'child' }, agy.env);
  assert.equal(events.snapshot().find(row => row.seat === 1)?.id, current);
});

test('Swarm uses a local authorized GET only, checks the project and never returns the link or board text',
  { skip: Number(process.versions.node.split('.')[0]) < 22 }, async t => {
    const { parent, dir, events } = setup(t);
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = parent;
    t.after(() => {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
    });
    const { DatabaseSync } = await import('node:sqlite');
    mkdirSync(path.join(parent, 'swarm'));
    const db = new DatabaseSync(path.join(parent, 'swarm', 'boards.sqlite'));
    const id = 'sw_0123456789abcdef';
    db.exec('CREATE TABLE boards(id TEXT, root TEXT)');
    db.prepare('INSERT INTO boards VALUES(?, ?)').run(id, parent);
    db.close();
    const token = 'a'.repeat(48);
    let state = 'working', redirect = false;
    const server = createServer((request, response) => {
      assert.equal(request.method, 'GET');
      assert.equal(request.url, '/' + token + '/data?after=9999999999');
      if (redirect) return response.writeHead(302, { Location: '/other' }).end();
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ id, state: 'running', goal: 'secret', updated: 12345679,
        coordinatorActual: { model: 'secret' },
        tasks: [{ id: 'tests', assignee: 'worker', brief: 'secret' }, { id: 'sk-private', assignee: 'worker' }],
        members: [{ name: 'worker', label: '测试', state, updated: 12345678, brief: 'secret' }] }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); });
    const address = server.address();
    assert(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/' + token + '/';
    await assert.rejects(events.observe(url.replace('127.0.0.1', 'example.com')), /完整链接/);
    await assert.rejects(events.observe(url), /当前项目/);
    const ours = new DatabaseSync(path.join(parent, 'swarm', 'boards.sqlite'));
    ours.prepare('UPDATE boards SET root=?').run(process.platform === 'win32' ? dir.toLowerCase() : dir);
    ours.close();
    await events.observe(url);
    assert.equal(events.observing(), true);
    assert.deepEqual(events.snapshot(), [
      { id, name: '协调人', root: id, provider: 'codex', status: '团队运行中', detail: 'Swarm · abcdef', at: 12345679 },
      { id: id + '-worker', name: 'worker', root: id, provider: 'codex',
        status: '工作中', detail: 'Swarm · abcdef · 测试 · tests', at: 12345678 },
    ]);
    state = 'submitted';
    for (let i = 0; i < 40 && events.snapshot()[1]?.status !== '已提交'; i++) await wait(100);
    assert.equal(events.snapshot()[1]?.status, '已提交');
    redirect = true;
    for (let i = 0; i < 40 && events.observing(); i++) await wait(100);
    assert.equal(events.observing(), false);
    assert.equal(events.observationLost(), true);
    assert.deepEqual(events.snapshot(), []);
    redirect = false;
    await events.observe(url);
    assert.equal(events.observing(), true);
    assert.equal(events.observationLost(), false);
    await events.observe('');
    assert.equal(events.observing(), false);
    assert.equal(events.observationLost(), false);
    assert.deepEqual(events.snapshot(), []);
    redirect = true;
    await assert.rejects(events.observe(url), /不可用/);
  });
