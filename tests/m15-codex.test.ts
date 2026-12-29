import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { conversation, createSource, linkedThreads } from '../src/server/discovery/codex.js';

const sqlite = { skip: Number(process.versions.node.split('.')[0]) < 22 };

function line(type: string, payload: object, ms = Date.now()) {
  return JSON.stringify({ type, payload, timestamp: new Date(ms).toISOString() }) + '\n';
}

const event = (type: string, ms?: number) => line('event_msg', { type, message: 'private' }, ms);

async function setup(t: TestContext) {
  const { DatabaseSync } = await import('node:sqlite');
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'codex-test-')));
  const dir = path.join(home, 'sessions', '2001', '01', '01');
  mkdirSync(dir, { recursive: true });
  const file = path.join(home, 'state_5.sqlite');
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE threads(id TEXT, rollout_path TEXT, originator TEXT, archived INTEGER, updated_at INTEGER)');
  function add(body: string, meta: Record<string, unknown> = {}, folder = dir) {
    const id = randomUUID();
    const file = path.join(folder, 'rollout-2001-01-01T00-00-00-' + id + '.jsonl');
    const header = { id, cwd: home, source: 'vscode', originator: 'Codex Desktop', ...meta };
    writeFileSync(file, line('session_meta', header) + body);
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, 0, ?)').run(id, path.toNamespacedPath(file), header.originator, Math.floor(Date.now() / 1000));
    return { file, id };
  }
  return { home, file, db, add, poll: createSource(home) };
}

test('Codex reads only recent desktop activity and relates subagents across appends', sqlite, async t => {
  const { home, file, poll, add } = await setup(t);
  const parent = add(event('task_started'), { cwd: path.toNamespacedPath(home) });
  const source = { subagent: { thread_spawn: { parent_thread_id: parent.id, agent_nickname: 'private' } } };
  const child = add(line('response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'test', input: 'private' }), { source });
  utimesSync(parent.file, 1, 1); // Windows can defer mtime updates until the writer closes.
  const before = readFileSync(file);
  const rows = await poll();
  assert.equal(rows.length, 2);
  const a = rows.find(r => r.thread === parent.id)!, b = rows.find(r => r.thread === child.id)!;
  assert.equal(a.project, home);
  assert.equal(a.source, 'codex');
  assert.equal(a.live, true);
  assert.equal(a.id, a.root);
  assert.equal(b.root, a.id);
  assert.notEqual(b.id, a.id);
  assert.equal(b.live, true);
  assert.match(b.detail, /代码/);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  assert.deepEqual(readFileSync(file), before);

  const output = line('response_item', { type: 'custom_tool_call_output', call_id: 'test', output: 'private' });
  appendFileSync(child.file, output);
  const tool = (await poll()).find(r => r.thread === child.id)!;
  assert.equal(tool.status, '工具返回');
  assert.match(tool.detail, /代码/);
  assert.doesNotMatch(JSON.stringify(tool), /private/);

  appendFileSync(parent.file, event('turn_aborted') + output);
  appendFileSync(child.file, event('task_complete') + event('token_count') + '{"type":');
  const next = await poll();
  assert(next.every(row => !row.live));
  assert.equal(next.find(r => r.thread === child.id)?.status, '本轮结束');
  assert.equal(next.find(r => r.thread === parent.id)?.status, '已中断');
  unlinkSync(child.file);
  assert.equal((await poll()).length, 1);
});

test('Codex expires evidence, sanitizes tool names and tolerates large records', sqlite, async t => {
  const { add, poll } = await setup(t);
  const now = Date.now();
  add(event('task_started', now - 301_000));
  add(event('task_started', now + 3_600_000));
  add(event('token_count'));
  add(event('task_started', now - 120_000) + event('token_count'));
  add(line('response_item', { type: 'message', text: 'private'.repeat(150_000) }) +
    line('response_item', { type: 'function_call', name: 'private', arguments: 'private' }), { cwd: '' });

  const rows = await poll();
  assert.equal(rows.length, 2);
  assert.equal(rows.filter(row => row.live).length, 1);
  assert.equal(rows.find(row => row.live)?.project, '');
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  assert.equal(rows.find(row => !row.live)?.at, now - 120_000);

  // Unchanged files must age out even on a cache hit.
  const clock = t.mock.method(Date, 'now', () => now + 100_000);
  assert.equal((await poll()).filter(row => row.live).length, 0);
  clock.mock.mockImplementation(() => now + 310_000);
  assert.deepEqual(await poll(), []);
});

test('Codex follows the resumed turn folder and degrades a snapshot when the last record exceeds the tail', sqlite, async t => {
  const { add, home, poll, db } = await setup(t);
  const project = path.join(home, 'new');
  const at = Date.now() - 1000;
  const { file } = add(event('task_started', at) + line('turn_context', { cwd: path.toNamespacedPath(project) }, at) +
    line('response_item', { type: 'function_call', name: 'exec_command', call_id: 'call' }, at));
  const [initial] = await poll();
  assert.equal(initial.project, project);
  assert.equal(initial.live, true);

  appendFileSync(file, line('response_item', { type: 'function_call_output', call_id: 'call', output: 'x'.repeat(524288) }));
  const [previous] = await poll();
  assert.equal(previous.project, project);
  assert.equal(previous.at, at);
  assert.equal(previous.live, false);
  assert.equal(previous.status, '近期活动');
  assert.deepEqual(await poll(), [previous]);
  appendFileSync(file, event('task_complete'));
  const [finished] = await poll();
  assert.equal(finished.project, project);
  assert.equal(finished.status, '本轮结束');
  // On a cold start, use the index when the turn context has already left the read window.
  db.exec('ALTER TABLE threads ADD COLUMN cwd TEXT');
  db.prepare('UPDATE threads SET cwd=?').run(path.toNamespacedPath(project));
  const [resumed] = await createSource(home)();
  assert.equal(resumed.project, project);
});

test('Codex ignores archived, foreign, mismatched and redirected rollouts', sqlite, async t => {
  const { home, add, poll, db } = await setup(t);
  const active = event('task_started');
  const old = add(active);
  db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(old.id);
  add(active, { id: randomUUID() });
  add(active, { originator: 'codex_cli_rs' });
  add(active, {}, home);
  const other = path.join(home, 'elsewhere');
  mkdirSync(other);
  const redir = path.join(home, 'sessions', '2002');
  symlinkSync(other, redir, 'junction');
  const indirect = path.join(redir, '01', '01');
  mkdirSync(indirect, { recursive: true });
  add(active, {}, indirect);
  assert.deepEqual(await poll(), []);
  const missing = path.join(home, 'missing');
  assert.deepEqual(await createSource(missing)(), []);
  assert.equal(existsSync(missing), false);
  db.exec('DROP TABLE threads');
  await assert.rejects(poll, /threads/);
});

test('Codex work steps contain only explicit public assistant prose and allowlisted tool metadata', sqlite, async t => {
  const { add, poll } = await setup(t);
  const item = (type: string, data: object) => line('response_item', { type, ...data });
  const message = (text: string, extra: object = {}) => item('message', {
    role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text }], ...extra,
  });
  add(message('private old task') + event('task_started') +
    message('private user input', { role: 'user' }) +
    message('private instructions', { role: 'developer' }) +
    message('private system', { role: 'system' }) +
    message('private reasoning', { channel: 'analysis' }) +
    message('private hidden message', { phase: null }) +
    message('private tool request', { recipient: 'functions.exec' }) +
    message('password=private') +
    item('reasoning', { summary: 'private', phase: 'commentary' }) +
    message('正在整理模块') +
    item('function_call', { name: 'exec_command', call_id: 'a', arguments: '{"cmd":"npm run build --private"}' }) +
    item('function_call_output', { call_id: 'a', output: '{"metadata":{"exit_code":2},"output":"private"}' }) +
    item('custom_tool_call', { name: 'apply_patch', input: '*** Begin Patch\n*** Update File: C:\\private\\office.ts\n+private\n*** End Patch' }) +
    item('function_call', { name: 'read_file', arguments: '{"path":"/private/secrets.json"}' }) +
    line('event_msg', { type: 'exec_command_end', command: ['pwsh', '-Command', 'npm test --private'], exit_code: 0, stdout: 'private' }) +
    message('已完成测试', { phase: 'final_answer' }) + event('task_complete'));
  const [row] = await poll();
  const steps = row.steps!;
  assert.equal(steps[0].text, '已完成测试');
  assert.equal(steps[0].kind, 'result');
  assert(steps.some(step => step.kind === 'progress' && step.text === '正在整理模块'));
  assert(steps.some(step => step.kind === 'file' && step.text === 'office.ts'));
  assert(steps.some(step => step.kind === 'tool' && step.text === 'npm run build'));
  assert(steps.some(step => step.kind === 'tool' && step.text === 'npm test'));
  assert(steps.some(step => step.kind === 'result' && step.text === '失败 · 退出码 2'));
  assert(steps.some(step => step.kind === 'result' && step.text === '成功 · 退出码 0'));
  assert.doesNotMatch(JSON.stringify(steps), /private|secrets|password|reasoning|Begin Patch/);
});

test('Codex caps the newest work steps and handles literal desktop wrappers without exposing scripts', sqlite, async t => {
  const { add, poll } = await setup(t);
  const now = Date.now();
  const exec = (input: string, age: number) => line('response_item', { type: 'custom_tool_call', name: 'exec', input }, now - age);
  add(event('task_started', now - 50) + Array.from({ length: 15 }, (_, i) => exec('private script', 30 - i)).join('') +
    exec('await tools.exec_command({cmd:"npm run typecheck && private"})', 3) +
    exec('await tools.apply_patch(String.raw\x60*** Begin Patch\n*** Add File: private/app.ts\n+private\n*** End Patch\x60)', 1));
  const [{ steps }] = await poll();
  assert(steps && steps.length === 12);
  assert(steps.every((step, i) => i === 0 || steps[i - 1].at >= step.at));
  assert(steps.some(step => step.text === 'app.ts'));
  assert(steps.some(step => step.text === 'npm run typecheck'));
  assert.doesNotMatch(JSON.stringify(steps), /private|tools\.|script/);
});

test('Codex refreshes from public progress without replaying commands or reopening a terminal turn', sqlite, async t => {
  const { add, poll } = await setup(t);
  const now = Date.now();
  const message = (text: string, phase = 'commentary') => line('response_item', {
    type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }],
  }, now);
  const started = event('task_started', now - 120_000);
  const progress = message('正在整理项目目录。');
  const a = add(started + message('我运行了 git checkout demo 分支。') + progress);
  const b = add(started + event('turn_aborted', now - 500) + progress);
  const c = add(started + event('task_complete', now - 500) + progress);
  const d = add(started + message('整理完毕。', 'final_answer'));
  const rows = await poll();
  const row = rows.find(r => r.thread === a.id)!;
  assert.equal(row.live, true);
  assert.equal(row.at, now);
  assert.equal(row.steps?.length, 1);
  assert.equal(row.steps?.[0].text, '正在整理项目目录。');
  assert.equal(rows.find(r => r.thread === b.id)?.status, '已中断');
  assert.equal(rows.find(r => r.thread === c.id)?.status, '本轮结束');
  assert.equal(rows.find(r => r.thread === d.id)?.live, false);
  assert.equal(rows.find(r => r.thread === d.id)?.at, now);
});

test('Codex maps known tools in exec calls to fixed operation names', sqlite, async t => {
  const { add, poll } = await setup(t);
  const wrapped = (name: string) => line('response_item', { type: 'custom_tool_call', name: 'exec',
    input: 'await tools.' + name + '({private: "private"})' });
  add(event('task_started') + ['apply_patch', 'mcp__swarm__board', 'mcp__swarm__post', 'exec_command',
    'write_stdin', 'mcp__cua_repl__js', 'web__run', 'private_custom'].map(wrapped).join(''));
  const [row] = await poll();
  const text = row.steps!.map(step => step.text).join(' ');
  for (const action of ['编辑文件', '查询团队看板', '发送团队消息', '终端', '等待结果', '浏览器检查', '查询资料']) {
    assert(text.includes(action), action);
  }
  assert.doesNotMatch(text, /private|tools\.|mcp__/);
});

const user = (message: string, at = Date.now()) => line('event_msg', { type: 'user_message', message }, at);
const hash = (id: string) => createHash('sha256').update(id).digest('hex');

test('Codex matches only full board hashes from the newest 512 unarchived desktop IDs, without reading logs', sqlite, async t => {
  const { home, db } = await setup(t);
  db.exec('ALTER TABLE threads DROP COLUMN rollout_path; BEGIN');
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)');
  const ids = Array.from({ length: 513 }, () => randomUUID());
  ids.forEach((id, i) => insert.run(id, 'Codex Desktop', 0, i + 1));
  const archived = randomUUID(), other = randomUUID();
  insert.run(archived, 'Codex Desktop', 1, 600);
  insert.run(other, 'codex_cli_rs', 0, 601);
  db.exec('COMMIT');
  const wanted = new Set([hash(ids[0]), hash(ids[1]), hash(ids[512]), hash(archived), hash(other),
    hash(ids[5]).slice(0, 24), ids[4]]);
  assert.deepEqual(await linkedThreads(home, wanted), new Map([[hash(ids[1]), ids[1]], [hash(ids[512]), ids[512]]]));
});

test('Codex allows older linked history only for the exact desktop thread and rechecks it on every page', sqlite, async t => {
  const { home, db, add, poll } = await setup(t);
  const at = Date.now() - 600_000;
  const parent = add(user('父会话', at) + event('task_complete', at));
  const source = { subagent: { thread_spawn: { parent_thread_id: parent.id } } };
  const body = user('仅此成员', at).repeat(41) + event('task_complete', at);
  const { id } = add(body, { source });
  const report = add(line('response_item', { type: 'message', role: 'assistant', phase: 'final_answer',
    content: [{ type: 'output_text', text: '结果' }] }, at));
  const rejected = [add(body, { id: parent.id }).id, add(body, { originator: 'codex_cli_rs' }).id,
    add(body, {}, home).id, add(user('private', at) + event('task_complete', Date.now() + 60_000)).id];
  db.prepare('UPDATE threads SET updated_at=?').run(Math.floor(at / 1000));
  assert.deepEqual(await poll(), []);
  assert.deepEqual(await conversation(home, id), { messages: [] });
  for (const invalid of [hash(parent.id), hash(id).slice(0, 24), id, ''])
    assert.deepEqual(await conversation(home, id, undefined, invalid), { messages: [] });
  for (const thread of rejected)
    assert.deepEqual(await conversation(home, thread, undefined, hash(thread)), { messages: [] });
  assert.equal((await conversation(home, report.id, undefined, hash(report.id))).messages[0]?.text, '结果');
  const first = await conversation(home, id, undefined, hash(id));
  assert.equal(first.messages.length, 40);
  assert(first.messages.every(m => m.text === '仅此成员'));
  assert(first.before);
  assert.equal((await conversation(home, id, first.before, hash(id))).messages.length, 1);
  db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(id);
  assert.deepEqual(await conversation(home, id, first.before, hash(id)), { messages: [] });
});

test('Codex conversation shows human UI events and explicit public replies, never injected or private context', sqlite, async t => {
  const { home, add, poll } = await setup(t);
  const now = Date.now();
  const reply = (text: string, extra = {}) => line('response_item', { type: 'message', role: 'assistant',
    phase: 'commentary', content: [{ type: 'output_text', text }], ...extra }, now - 100);
  const question = '请检查这段代码：\nconst x = 42;';
  const { id } = add(event('task_started', now - 500) + user(question, now - 400) +
    user('# AGENTS.md instructions for private') + user('<environment_context>private</environment_context>') +
    user('<user_shell_command>private</user_shell_command>') + user('<command-name>private</command-name>') +
    user('Message Type: NEW_TASK\nprivate') + user('<subagent_notification>private</subagent_notification>') +
    line('event_msg', { type: 'user_message', source: 'developer', message: 'private' }) +
    line('event_msg', { type: 'user_message', visible: false, message: 'private' }) +
    reply('private', { visible: false }) + reply('private', { synthetic: true }) +
    reply('private', { role: 'developer' }) + reply('private', { role: 'system' }) +
    reply('private', { role: 'user' }) + reply('private', { phase: null }) +
    reply('private', { channel: 'analysis' }) + reply('private', { recipient: 'functions.exec' }) +
    line('response_item', { type: 'reasoning', summary: 'private' }) +
    line('response_item', { type: 'function_call_output', output: 'private' }) +
    user('password=private', now - 200) + reply('正在检查', { content: [
      { type: 'output_text', text: '正在检查' },
      { type: 'output_text', hidden: true, text: 'private hidden' },
      { type: 'output_text', visible: false, text: 'private invisible' },
      { type: 'output_text', internal: true, text: 'private internal' },
      { type: 'output_text', channel: 'analysis', text: 'private analysis' },
      { type: 'output_text', recipient: 'functions.exec', text: 'private command' },
    ] }) +
    line('response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [
      { type: 'output_text', text: '结论' }, { type: 'input_text', text: 'private' }, { type: 'output_text', text: '没有问题。' },
    ] }, now) + event('task_complete') + '{"type":"event_msg"');
  const [activity] = await poll();
  assert.equal(activity.steps?.find(step => step.kind === 'progress')?.text, '正在检查');
  assert.doesNotMatch(JSON.stringify(activity), /const x = 42|private/);
  const page = await conversation(home, id);
  assert.equal(page.before, undefined);
  assert.deepEqual(page.messages.map(m => [m.role, m.text]), [
    ['user', question], ['user', '[已隐藏敏感内容]'], ['assistant', '正在检查'], ['assistant', '结论\n没有问题。'],
  ]);
  assert.doesNotMatch(JSON.stringify(page), /private|password|environment_context/);
});

test('Codex conversation pages by byte offsets without losing multibyte records, even across large tool outputs', sqlite, async t => {
  const { home, add } = await setup(t);
  const now = Date.now();
  const expected = Array.from({ length: 93 }, (_, i) => '记录 ' + i + ' 🌿');
  const lines = expected.map((text, i) => user(text, now - 600_000 + i));
  lines.splice(3, 0, line('response_item', { type: 'function_call_output', output: 'x'.repeat(2_200_000) }));
  const { id } = add(lines.join('') + event('task_started'));
  const collected: string[] = [];
  let cursor: number | undefined;
  let pages = 0;
  do {
    const page = await conversation(home, id, cursor);
    assert(page.messages.length > 0 && page.messages.length <= 40);
    assert(!page.before || (page.before > 0 && (!cursor || page.before < cursor)));
    collected.unshift(...page.messages.map(m => m.text));
    cursor = page.before;
    assert(++pages < 10);
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(collected, expected);
});

test('Codex skips tool-only windows on the first page and keeps equal messages across the cursor', sqlite, async t => {
  const { home, add } = await setup(t);
  const repeated = user('同一条 🌿');
  const huge = line('response_item', { type: 'function_call_output', output: 'x'.repeat(2_500_000) });
  const { id, file } = add(repeated.repeat(80) + huge + event('task_complete') + user('partial').trimEnd());
  const newest = await conversation(home, id);
  assert.equal(newest.messages.length, 40);
  assert(newest.before);
  appendFileSync(file, '\n' + user('newer'));
  const earlier = await conversation(home, id, newest.before);
  assert.equal(earlier.before, undefined);
  assert.deepEqual(earlier.messages, newest.messages);
  assert(earlier.messages.every(m => m.text === '同一条 🌿'));
});

test('Codex can recheck recent activity behind a large final tool result without accepting stale activity', sqlite, async t => {
  const { home, add } = await setup(t);
  const output = line('response_item', { type: 'function_call_output', output: 'x'.repeat(2_000_000) });
  const body = user('继续 🌿');
  const { id } = add(event('task_started') + body + output);
  assert.deepEqual((await conversation(home, id)).messages.map(m => m.text), ['继续 🌿']);
  const stale = add(event('task_started', Date.now() - 600_000) + body + output);
  assert.deepEqual(await conversation(home, stale.id), { messages: [] });
});

test('Codex retries a message split in the middle of a UTF-8 character', sqlite, async t => {
  const { home, add } = await setup(t);
  const now = Date.now();
  const message = user('跨页 🌿', now - 2);
  const tool = (output: string) => line('response_item', { type: 'function_call_output', output }, now - 1);
  const tail = event('task_complete', now);
  const bytesAfter = Buffer.byteLength(message.slice(message.indexOf('🌿')) + tool('') + tail);
  const { id } = add(user('前一条', now - 3) + message + tool('x'.repeat(1024 * 1024 + 2 - bytesAfter)) + tail);
  const page = await conversation(home, id);
  assert.deepEqual(page.messages.map(m => m.text), ['前一条', '跨页 🌿']);
  assert.equal(page.before, undefined);
});

test('Codex keeps public text with large attachments but never returns the attachment or hidden text', sqlite, async t => {
  const { home, add } = await setup(t);
  const images = ['data:image/png;base64,' + 'x'.repeat(1_200_000)];
  const { id } = add(user('前一条') +
    line('event_msg', { type: 'user_message', message: '带图片 🌿', images }) +
    line('event_msg', { type: 'user_message', message: 'private', images, hidden: true }) +
    user('后一条') + event('task_complete'));
  const page = await conversation(home, id);
  assert.deepEqual(page.messages.map(m => m.text), ['前一条', '带图片 🌿', '后一条']);
  assert.equal(page.before, undefined);
  assert.equal(page.skipped, undefined);
  assert.doesNotMatch(JSON.stringify(page), /images|base64|private|x{32}/);
});

test('Codex reports an oversized record without dropping either neighboring message', sqlite, async t => {
  const { home, add } = await setup(t);
  const now = Date.now();
  const large = line('event_msg', { type: 'user_message', message: 'oversized', images: ['x'.repeat(8 * 1024 * 1024)] }, now - 2);
  const { id } = add(user('前一条', now - 3) + large + user('后一条', now - 1) + event('task_complete', now));
  const page = await conversation(home, id);
  assert.deepEqual(page.messages.map(m => m.text), ['前一条', '后一条']);
  assert.equal(page.skipped, true);
  assert.equal(page.before, undefined);
});

test('Codex revalidates the selected thread, cursor and file before viewing any conversation', sqlite, async t => {
  const { home, db, add } = await setup(t);
  const body = user('private') + event('task_started');
  const { id, file } = add(body);
  for (const invalid of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(await conversation(home, id, invalid), { messages: [] });
  }
  for (const thread of [file, randomUUID(), add(body, { id: randomUUID() }).id, add(body, {}, home).id,
    add(user('private') + event('task_started', Date.now() - 600_000)).id]) {
    assert.deepEqual(await conversation(home, thread), { messages: [] });
  }
  db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(id);
  assert.deepEqual(await conversation(home, id), { messages: [] });
});
