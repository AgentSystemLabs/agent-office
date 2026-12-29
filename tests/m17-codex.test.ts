import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { conversation, createSource } from '../src/server/discovery/codex.js';

const sqlite = { skip: Number(process.versions.node.split('.')[0]) < 22 };
const old = Date.now() - 600_000;
const line = (type: string, payload: object, at = old) =>
  JSON.stringify({ type, payload, timestamp: new Date(at).toISOString() }) + '\n';

async function fixture(t: TestContext) {
  const { DatabaseSync } = await import('node:sqlite');
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'idle-codex-')));
  const dir = path.join(home, 'sessions', '2026', '01', '01');
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  t.after(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE threads(id TEXT, rollout_path TEXT, originator TEXT, archived INTEGER, updated_at INTEGER, cwd TEXT)');
  const project = path.join(home, 'Atlas');
  const projects = new Set([process.platform === 'win32' ? project.toLowerCase() : project]);
  function add(cwd = project, meta = {}, at = old, body = line('event_msg', { type: 'task_complete' }, at)) {
    const id = randomUUID();
    const file = path.join(dir, 'rollout-2026-01-01T00-00-00-' + id + '.jsonl');
    const header = { id, cwd, originator: 'Codex Desktop', source: 'vscode', ...meta };
    writeFileSync(file, line('session_meta', header, at) + body);
    db.prepare("INSERT INTO threads VALUES (?, ?, 'Codex Desktop', 0, ?, ?)").run(
      id, file, Math.floor(at / 1000), path.toNamespacedPath(cwd));
    return { file, id };
  }
  return { home, db, add, project, projects, poll: createSource(home, projects) };
}

test('Codex checks the selected project in the index before opening an idle rollout', sqlite, async t => {
  const { home, db, add, project, projects, poll } = await fixture(t);
  const idle = add();
  const other = add(project + '-other');
  const recent = add(project + '-other', {}, Date.now());
  const open = t.mock.method(fs, 'open');
  syncBuiltinESMExports();
  t.after(() => { open.mock.restore(); syncBuiltinESMExports(); });
  assert.deepEqual((await createSource(home)()).map(r => r.thread), [recent.id]);
  const rows = await poll();
  assert.deepEqual(rows.map(r => r.thread), [recent.id, idle.id]);
  assert.equal(rows[0].codexIdle, undefined);
  assert.equal(rows[1].codexIdle, true);
  assert.equal(rows[1].live, false);
  assert.equal(rows[1].root, rows[1].id);
  assert.equal(rows[1].at, old);
  assert(open.mock.calls.some(c => c.arguments[0] === idle.file));
  assert(!open.mock.calls.some(c => c.arguments[0] === other.file));
  const [key] = projects;
  projects.clear();
  assert.deepEqual((await poll()).map(r => r.thread), [recent.id]);
  projects.add(key);
  db.exec('ALTER TABLE threads DROP COLUMN cwd');
  assert.deepEqual((await poll()).map(r => r.thread), [recent.id]);
  assert.equal(open.mock.calls.filter(c => c.arguments[0] === idle.file).length, 1);
});

test('Codex excludes archived, foreign, unconfirmed and child sessions from idle desks', sqlite, async t => {
  const { project, db, add, poll } = await fixture(t);
  const parent = add();
  db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(parent.id);
  db.prepare("UPDATE threads SET originator='codex_cli_rs' WHERE id=?").run(add().id);
  add(project, { source: { subagent: { thread_spawn: { parent_thread_id: parent.id } } } });
  add(project, { source: { subagent: {} } });
  add(project, { originator: 'codex_cli_rs' });
  add(project, { id: randomUUID() });
  add(project, { cwd: project + '-other' });
  add(project, {}, old, line('event_msg', { type: 'task_started' }));
  const moved = add();
  appendFileSync(moved.file, line('turn_context', { cwd: project + '-other' }));
  assert.deepEqual(await poll(), []);
});

test('Only explicit terminal events mark a selected Desktop root idle, even when activity ages out', sqlite, async t => {
  const { project, add, poll } = await fixture(t);
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const reply = line('response_item', {
    type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: '已完成' }],
  }, now);
  const idle = add(project + path.sep, {}, now, reply + line('event_msg', { type: 'turn_aborted' }, now));
  add(project, {}, now, reply);
  add(project, {}, now, line('event_msg', { type: 'task_started' }, now - 120_000));
  add(project, { source: { subagent: { thread_spawn: { parent_thread_id: idle.id } } } }, now);
  const rows = await poll();
  assert.equal(rows.length, 4);
  assert(rows.every(r => !r.live));
  assert.deepEqual(rows.filter(r => r.codexIdle).map(r => r.thread), [idle.id]);
  assert.equal(rows.find(r => r.codexIdle)?.steps?.length, 1);
  clock.mock.mockImplementation(() => now + 310_000);
  const aged = await poll();
  assert.deepEqual(aged.map(r => r.thread), [idle.id]);
  assert(!aged[0].steps?.length);
  appendFileSync(idle.file, line('event_msg', { type: 'task_started' }, Date.now()));
  assert.deepEqual(await poll(), []);
});

test('Codex includes at most eight idle main threads in index order and rechecks their eligibility', sqlite, async t => {
  const { add, db, project, poll } = await fixture(t);
  const ids = Array.from({ length: 10 }, (_, i) => add(project, {}, old - 1000 * i).id);
  assert.deepEqual((await poll()).map(r => r.thread), ids.slice(0, 8));
  db.prepare('UPDATE threads SET cwd=? WHERE id=?').run(project + '-other', ids[0]);
  db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(ids[1]);
  assert.deepEqual((await poll()).map(r => r.thread), ids.slice(2));
});

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const input = (text: string, payload = {}, part = {}) => line('response_item', {
  type: 'message', role: 'user', content: [{ type: 'input_text', text, ...part }], ...payload,
});

test('Codex reconstructs only the exact queued input, once, without consuming receipts or hiding UI repeats', sqlite, async t => {
  const { home, project, add } = await fixture(t);
  const ui = (message: string) => line('event_msg', { type: 'user_message', message });
  const text = '继续执行 🌿\n第二步';
  const body = input('差一个空格 ') + input('未入队') + input(text) + input(text) +
    ui('一') + input('一') + input('二') + ui('二') + ui('重复') + ui('重复') +
    line('event_msg', { type: 'task_complete' });
  const { id } = add(project, {}, old, body);
  const queued = new Set([text, '一', '二', '重复', '差一个空格'].map(digest));
  const read = async (receipts?: ReadonlySet<string>) =>
    (await conversation(home, id, undefined, digest(id), receipts)).messages.map(m => [m.role, m.text]);
  const normal = ['一', '二', '重复', '重复'].map(body => ['user', body]);
  assert.deepEqual(await read(), normal);
  assert.deepEqual(await read(new Set([text, digest(text).slice(0, 24)])), normal);
  assert.deepEqual(await read(queued), [['user', text], ...normal]);
  assert.deepEqual(await read(queued), [['user', text], ...normal]);
  assert.deepEqual(await conversation(home, id, undefined, undefined, queued), { messages: [] });
});

test('Queued receipts never authorize hidden, injected, multipart or malformed Codex input', sqlite, async t => {
  const { home, project, add } = await fixture(t);
  const text = '不可见';
  const blocked = ['# AGENTS.md instructions', '<environment_context>注入', 'Message Type: NEW_TASK', '原文\x00异常',
    'x'.repeat(4257), '\ud800'];
  const body = line('event_msg', { type: 'user_message', message: '保留相邻输入' }) +
    blocked.map(s => input(s)).join('') +
    input(text, { hidden: true }) + input(text, { role: 'system' }) + input(text, { type: 'tool' }) +
    input(text, { source: 'developer' }) + input(text, { channel: 'analysis' }) + input(text, { recipient: 'tools' }) +
    input(text, {}, { visible: false }) + input(text, {}, { internal: true }) + input(text, {}, { type: 'output_text' }) +
    input(text, { truncated: true }) + input(text, {}, { visibility: 'private' }) +
    input(text, { content: [{ type: 'input_text', text }, { type: 'input_text', text }] }) +
    input(text, { content: [null] }) + input(text, {}, { text: { value: text } }) +
    line('event_msg', { type: 'task_complete' });
  const { id } = add(project, {}, old, body);
  const queued = new Set([text, ...blocked].map(digest));
  const page = await conversation(home, id, undefined, digest(id), queued);
  assert.deepEqual(page.messages.map(m => m.text), ['保留相邻输入']);
});
