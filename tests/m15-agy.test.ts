import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { conversation, createSource, officeReplySuffix } from '../src/server/discovery/agy.js';

function uint(n: number): Buffer {
  const bytes = [];
  while (n >= 128) {
    bytes.push(128 + (n % 128));
    n = Math.floor(n / 128);
  }
  return Buffer.from([...bytes, n]);
}

function field(tag: number, value: number | string | Buffer) {
  if (typeof value === 'number') return Buffer.concat([uint(tag * 8), uint(value)]);
  const bytes = Buffer.from(value);
  return Buffer.concat([uint(tag * 8 + 2), uint(bytes.length), bytes]);
}

function summary(thread: string, uri: string, { root = thread, at = Date.now(), state = 2, swarm = false } = {}) {
  const agent = Buffer.concat([field(1, 'worker'), field(2, swarm ? 'Swarm Worker (private)' : 'private')]);
  const meta = Buffer.concat([field(6, root), ...(root !== thread ? [field(5, root), field(8, agent)] : [])]);
  const row = Buffer.concat([field(1, 'private'), field(3, field(1, Math.floor(at / 1000))), field(5, state),
    field(9, field(1, uri)), field(17, meta)]);
  return field(1, Buffer.concat([field(1, thread), field(2, row)]));
}

function event(at = Date.now(), status = 'DONE', name = 'run_command') {
  return JSON.stringify({ type: 'PLANNER_RESPONSE', status, created_at: new Date(at).toISOString(),
    tool_calls: [{ name, args: { CommandLine: 'private' } }], content: 'private', thinking: 'private' }) + '\n';
}

function setup(t: TestContext) {
  const home = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'agy-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, 'antigravity');
  const brain = path.join(home, 'relocated');
  mkdirSync(dir);
  mkdirSync(brain);
  symlinkSync(brain, path.join(dir, 'brain'), 'junction');
  function transcript(thread: string, text: string) {
    const logs = path.join(brain, thread, '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    const file = path.join(logs, 'transcript.jsonl');
    writeFileSync(file, text);
    return file;
  }
  return { home, brain, transcript, index: path.join(dir, 'agyhub_summaries_proto.pb'), poll: createSource(home) };
}

test('Antigravity reads a relocated desktop index and distinguishes Swarm and regular child threads', async t => {
  const { home, transcript, index, poll } = setup(t);
  const project = path.join(home, '项目 A');
  const uri = pathToFileURL(project).href;
  const root = randomUUID(), worker = randomUUID(), other = randomUUID();
  const data = Buffer.concat([summary(root, uri), summary(worker, uri, { root, swarm: true }),
    summary(other, uri, { root, state: 1 })]);
  writeFileSync(index, data);
  const file = transcript(root, event());
  transcript(worker, 'x'.repeat(200_000) + '\n' + event(Date.now(), 'RUNNING', 'private') + '{"type":');
  transcript(other, event());
  const before = readFileSync(file);
  const rows = await poll();
  assert.equal(rows.length, 3);
  const parent = rows.find(r => r.thread === root)!;
  assert.equal(parent.root, parent.id);
  assert.match(parent.id, /^agy-[a-f0-9]{24}$/);
  assert.equal(parent.live, true);
  assert.match(parent.detail, /终端/);
  assert(rows.every(r => r.project === project && r.root === parent.id && r.provider === 'agy' && r.source === 'agy'));
  assert.match(rows.find(r => r.thread === worker)!.name, /Swarm/);
  assert.doesNotMatch(rows.find(r => r.thread === other)!.name, /Swarm/);
  assert.equal(rows.find(r => r.thread === other)!.live, false);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  assert.deepEqual(readFileSync(index), data);
  assert.deepEqual(readFileSync(file), before);
  appendFileSync(file, JSON.stringify({ type: 'GENERIC', status: 'DONE', created_at: new Date().toISOString(),
    content: 'private' }) + '\n');
  const result = (await poll()).find(r => r.thread === root)!;
  assert.equal(result.status, '工具返回');
  assert.match(result.detail, /终端/);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  appendFileSync(file, event(Date.now(), 'CANCELED'));
  const canceled = (await poll()).find(r => r.thread === root)!;
  assert.equal(canceled.live, false);
  assert.equal(canceled.status, '已中断');
  unlinkSync(file);
  assert.equal((await poll()).length, 2);
  unlinkSync(index);
  assert.deepEqual(await poll(), []);
});

test('Antigravity rejects stale, malformed and redirected evidence and recovers after a partial index', async t => {
  const { home, brain, transcript, index, poll } = setup(t);
  const absent = path.join(home, 'missing');
  assert.deepEqual(await createSource(absent)(), []);
  assert.equal(existsSync(absent), false);
  writeFileSync(index, Buffer.from([10, 128]));
  await assert.rejects(poll, /索引/);
  const now = Date.now(), uri = pathToFileURL(home).href;
  const ids = Array.from({ length: 8 }, () => randomUUID());
  writeFileSync(index, Buffer.concat([
    summary(ids[0], 'file://remote/private'),
    summary(ids[1], uri, { at: now - 301_000 }),
    summary(ids[2], uri, { root: 'invalid' }),
    summary(ids[3], uri, { state: 77 }),
    ...ids.slice(4).map(id => summary(id, uri)),
  ]));
  transcript(ids[0], event(now - 120_000));
  for (const id of ids.slice(1, 4)) transcript(id, event());
  transcript(ids[4], event(now + 60_000));
  transcript(ids[5], event(now - 301_000));
  transcript(ids[6], 'invalid\n');
  symlinkSync(path.join(brain, ids[1]), path.join(brain, ids[7]), 'junction');
  const rows = await poll();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].thread, ids[0]);
  assert.equal(rows[0].project, '');
  assert.equal(rows[0].live, false);
  assert.equal(rows[0].at, now - 120_000);
});

test('oversized tool output preserves only recent verified activity until the next complete event', async t => {
  const { home, index, transcript, poll } = setup(t);
  const thread = randomUUID(), now = Date.now(), at = now - 30_000;
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  const file = transcript(thread, event(at, 'DONE', 'read_file'));
  assert.equal((await poll())[0].live, true);
  const large = JSON.stringify({ type: 'GENERIC', status: 'DONE', created_at: new Date(now).toISOString(),
    content: 'private'.repeat(20_000) }) + '\n';
  appendFileSync(file, large);
  assert.deepEqual(await createSource(home)(), []);
  for (let i = 0; i < 2; i++) {
    const [row] = await poll();
    assert.equal(row.at, at);
    assert.equal(row.live, false);
    assert.equal(row.status, '近期活动');
    assert.doesNotMatch(row.detail, /private|读取文件/);
  }
  appendFileSync(file, event(now, 'ERROR'));
  assert.equal((await poll())[0].status, '执行出错');
  appendFileSync(file, 'invalid\n');
  assert.deepEqual(await poll(), []);
  appendFileSync(file, large);
  assert.deepEqual(await poll(), []);
  appendFileSync(file, event(at));
  assert.equal((await poll())[0].at, at);
  unlinkSync(file);
  assert.deepEqual(await poll(), []);
  writeFileSync(file, large);
  assert.deepEqual(await poll(), []);
  appendFileSync(file, event(at));
  assert.equal((await poll())[0].at, at);
  appendFileSync(file, large);
  t.mock.method(Date, 'now', () => at + 300_001);
  assert.deepEqual(await poll(), []);
});

test('Antigravity shows file basenames, fixed command categories and results without transcript content', async t => {
  const { home, transcript, index, poll } = setup(t);
  const thread = randomUUID(), now = Date.now();
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  function line(offset: number, type: string, fields: object = {}) {
    return JSON.stringify({ type, created_at: new Date(now + offset).toISOString(), status: 'DONE',
      source: 'MODEL', thinking: 'private', content: 'private', ...fields }) + '\n';
  }
  const file = transcript(thread,
    line(-6000, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'search_web' }] }) +
    line(-5000, 'USER_INPUT', { source: 'USER_EXPLICIT' }) +
    line(-4000, 'PLANNER_RESPONSE', { tool_calls: [
      { name: 'read_file', args: { Path: 'C:\\private\\数据.ts' } },
      { name: 'edit_file', args: { Path: '/private/core.test.ts', Replacement: 'private' } },
      { name: 'write_file', args: { Path: '/private/sk-abcdefghi.txt', Content: 'private' } },
      { name: 'run_command', args: { CommandLine: 'npm run build --private', toolSummary: 'private' } },
    ] }) +
    line(-3000, 'GENERIC', { exit_code: 0 }) +
    line(-2000, 'PLANNER_RESPONSE', { tool_calls: [
      { name: 'private', args: { Path: '/private/ignored.ts' } },
      { name: 'run_command', args: { CommandLine: 'npm test; echo private' } },
    ] }) +
    line(-1000, 'GENERIC', { exit_code: 1, error: 'private' }) +
    line(0, 'PLANNER_RESPONSE'));
  const [row] = await poll();
  assert.doesNotMatch(JSON.stringify(row), /private|ignored|sk-|npm|联网搜索|echo/);
  const steps = row.steps!;
  assert.deepEqual(steps.map(s => s.kind), ['result', 'tool', 'tool', 'result', 'file', 'file', 'tool']);
  assert.match(steps[0].text, /失败/);
  assert.match(steps[2].text, /测试/);
  assert.match(steps[3].text, /成功/);
  assert.match(steps[4].text, /数据\.ts/);
  assert.match(steps[5].text, /core\.test\.ts/);
  assert.match(steps[6].text, /构建/);
  appendFileSync(file, Array.from({ length: 14 }, (_, i) => line(i - 14, 'GENERIC', { exit_code: i })).join(''));
  const capped = (await poll())[0].steps!;
  assert.equal(capped.length, 12);
  assert.deepEqual(capped.map(s => s.at), Array.from({ length: 12 }, (_, i) => now - 1 - i));
});

function input(content: string, fields: object = {}) {
  return JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE',
    created_at: new Date().toISOString(), content, ...fields }) + '\n';
}

test('conversation exposes only explicit human messages on demand and excludes private context', async t => {
  const { home, index, transcript, poll } = setup(t);
  const thread = randomUUID(), uri = pathToFileURL(home).href;
  writeFileSync(index, summary(thread, uri));
  const code = '只在会话内可见\nconst value = 42;';
  const file = transcript(thread, input(code) +
    input('<USER_REQUEST>第二条</USER_REQUEST>\n<ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>') +
    input('password=private\n继续') + input('<SYSTEM_MESSAGE>private</SYSTEM_MESSAGE>') +
    input('private', { source: 'SYSTEM' }) + input('private', { type: 'GENERIC' }) +
    input('private', { role: 'assistant' }) + input('<injected_context>private</injected_context>') +
    input('private', { truncated_fields: ['content'] }) + input('Message Type: NEW_TASK\nprivate') +
    input('private', { source: 'MODEL', type: 'PLANNER_RESPONSE', thinking: 'private' }) +
    input('private', { type: 'SYSTEM_MESSAGE' }) + input('private', { status: 'ERROR' }) +
    input('private', { type: 'PLANNER_RESPONSE', source: 'MODEL' }) +
    input('private', { created_at: 'invalid' }) + event() + '{"content":"private"');
  const before = readFileSync(file);
  assert.doesNotMatch(JSON.stringify(await poll()), /只在会话内可见|第二条|private/);
  const page = await conversation(home, thread);
  assert.deepEqual(page.messages.map(m => m.text), [code, '第二条', '[已隐藏敏感内容]\n继续']);
  assert(page.messages.every(m => m.role === 'user'));
  assert.equal(page.before, undefined);
  assert.deepEqual(readFileSync(file), before);
});

test('visibility flags override Antigravity explicit input markers', async t => {
  const { home, index, transcript } = setup(t);
  const thread = randomUUID();
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  const hidden = [{ hidden: true }, { internal: true }, { synthetic: true }, { visible: false },
    { recipient: 'tool' }, { channel: 'analysis' }];
  transcript(thread, input('本人输入', { hidden: false }) + hidden.map(flag => input('private', flag)).join(''));
  assert.deepEqual((await conversation(home, thread)).messages.map(m => m.text), ['本人输入']);
});

test('Antigravity pages by bytes without gaps through multibyte and oversized non-message records', async t => {
  const { home, transcript, index } = setup(t);
  const thread = randomUUID(), uri = pathToFileURL(home).href;
  writeFileSync(index, summary(thread, uri));
  const clock = Date.now();
  const texts = Array.from({ length: 89 }, (_, i) => '第 ' + i + ' 条 🍃');
  const rows = texts.map((s, i) => input(s, { created_at: new Date(clock - (90 - i) * 60_000).toISOString() }));
  const huge = input('x'.repeat(1_100_000), { type: 'GENERIC' });
  const file = transcript(thread, rows.slice(0, 19).join('') + huge + rows.slice(19).join('') + event());
  let page = await conversation(home, thread);
  assert.equal(page.messages.length, 40);
  const all = page.messages.map(m => m.text);
  appendFileSync(file, input('new'));
  while (page.before) {
    const offset = page.before;
    page = await conversation(home, thread, offset);
    assert(page.messages.length > 0);
    assert((page.before ?? 0) < offset);
    all.unshift(...page.messages.map(m => m.text));
  }
  assert.deepEqual(all, texts);
});

test('Antigravity skips multiple tool-only windows and shows no planner text or incomplete line', async t => {
  const { home, transcript, index } = setup(t);
  const thread = randomUUID();
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  const huge = input('x'.repeat(2_500_000), { type: 'GENERIC' });
  const planner = input('private', { type: 'PLANNER_RESPONSE', source: 'MODEL', is_complete_response: true });
  transcript(thread, input('之前 🌿') + huge + planner + event() + input('partial').trimEnd());
  const page = await conversation(home, thread);
  assert.equal(page.before, undefined);
  assert.deepEqual(page.messages.map(m => m.text), ['之前 🌿']);
});

test('Antigravity verifies even a large final tool record and rejects stale activity', async t => {
  const { home, transcript, index } = setup(t);
  const thread = randomUUID();
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  const huge = 'x'.repeat(2_000_000);
  const file = transcript(thread, input('之前 🌿') + input(huge, { type: 'GENERIC' }));
  assert.deepEqual((await conversation(home, thread)).messages.map(m => m.text), ['之前 🌿']);
  appendFileSync(file, input(huge, { type: 'GENERIC', created_at: new Date(Date.now() - 600_000).toISOString() }));
  assert.deepEqual(await conversation(home, thread), { messages: [] });
});

test('Antigravity conversation rechecks discovery, local files and cursors', async t => {
  const { home, brain, transcript, index } = setup(t);
  const uri = pathToFileURL(home).href, thread = randomUUID(), other = randomUUID(), indirect = randomUUID();
  writeFileSync(index, Buffer.concat([summary(thread, uri), summary(indirect, uri)]));
  const file = transcript(thread, input('private'));
  transcript(other, input('private'));
  symlinkSync(path.join(brain, thread), path.join(brain, indirect), 'junction');
  for (const id of [other, indirect, '../' + thread]) assert.deepEqual(await conversation(home, id), { messages: [] });
  for (const cursor of [0, -1, 1.25, Infinity, 999999]) {
    assert.deepEqual(await conversation(home, thread, cursor), { messages: [] });
  }
  writeFileSync(file, input('private', { created_at: new Date(Date.now() - 301_000).toISOString() }));
  assert.deepEqual(await conversation(home, thread), { messages: [] });
  appendFileSync(file, event());
  writeFileSync(index, summary(thread, uri, { at: Date.now() - 301_000 }));
  assert.deepEqual(await conversation(home, thread), { messages: [] });
  unlinkSync(index);
  assert.deepEqual(await conversation(home, thread), { messages: [] });
});

test('only an exact office reply addressed to a receipt of this thread is public', async t => {
  const { home, index, transcript, poll } = setup(t);
  const thread = randomUUID(), id = randomUUID(), other = randomUUID();
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  const wrap = (body: string, nonce: string = id) => '<office-reply id="' + nonce + '">' + body + '</office-reply>';
  const reply = (content: string, fields: object = {}) =>
    input(content, { type: 'PLANNER_RESPONSE', source: 'MODEL', thinking: 'private', ...fields });
  const blocked = [{ source: 'USER_EXPLICIT' }, { type: 'GENERIC' }, { status: 'RUNNING' }, { status: 'ERROR' },
    { hidden: true }, { internal: true }, { synthetic: true }, { visible: false }, { role: 'user' },
    { public: false }, { private: true }, { visibility: 'internal' },
    { is_complete_response: false }, { channel: 'analysis' }, { phase: 'planning' }, { target: 'TARGET_ENVIRONMENT' },
    { recipient: 'tool' }, { truncated_fields: ['content'] }, { truncated: true }, { tool_calls: [{ name: 'read_file' }] }];
  const rejected = [wrap('private', other), wrap('private', 'short'), 'private' + wrap('private'), wrap('private') + ' ',
    wrap(wrap('private')), wrap('<think>private</think>'), wrap('Message Type: NEW_TASK\nprivate'), wrap('  ')];
  transcript(thread, input('问题') + reply('private', { thinking: wrap('private') }) +
    blocked.map(flag => reply(wrap('private'), flag)).join('') + rejected.map(body => reply(body)).join('') +
    reply(wrap('公开回复\npassword=private\n第二行'), { channel: 'final' }) + reply(wrap('private')).trimEnd());
  assert.doesNotMatch(JSON.stringify(await poll()), /private|公开回复|office-reply/);
  assert.deepEqual((await conversation(home, thread)).messages.map(m => m.text), ['问题']);
  const receipts = new Set([id, 'short']);
  const page = await conversation(home, thread, undefined, { receipts });
  assert.deepEqual(page.messages.map(({ role, text }) => [role, text]),
    [['user', '问题'], ['assistant', '公开回复\n[已隐藏敏感内容]\n第二行']]);
  receipts.clear();
  assert.deepEqual((await conversation(home, thread, undefined, { receipts })).messages.map(m => m.text), ['问题']);
});

test('Antigravity strips only the confirmed, exact office suffix from explicit input', async t => {
  const { home, index, transcript } = setup(t);
  const thread = randomUUID(), tag = randomUUID(), other = randomUUID();
  const suffix = officeReplySuffix(tag), wrong = officeReplySuffix(other);
  const changed = suffix.replace('仅将', '请将'), masked = officeReplySuffix('[已隐藏]');
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  transcript(thread, input('原文\n第二行' + suffix) +
    input('<USER_REQUEST>\n原文二' + suffix + '\n</USER_REQUEST>\n<ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>') +
    input('另一会话' + wrong) + input('修改过' + changed) + input('引用' + suffix + '\n补充') +
    input('保留无效编号' + officeReplySuffix('invalid')) + input('private' + suffix, { hidden: true }) +
    input('<SYSTEM_MESSAGE>private</SYSTEM_MESSAGE>' + suffix));
  assert.equal((await conversation(home, thread)).messages[0].text, '原文\n第二行' + masked);
  const page = await conversation(home, thread, undefined, { receipts: new Set([randomUUID(), tag, 'invalid']) });
  assert.deepEqual(page.messages.map(m => m.text), ['原文\n第二行', '原文二', '另一会话' + masked,
    '修改过' + masked.replace('仅将', '请将'), '引用' + masked + '\n补充', '保留无效编号' + officeReplySuffix('invalid')]);
});

test('only the eight newest idle sessions per selected project extend recent discovery and reading', async t => {
  const { home, index, transcript, poll } = setup(t);
  const now = Date.now(), old = now - 600_000;
  const project = path.join(home, 'Project A'), other = path.join(home, 'Project A extra');
  const projects = new Set([process.platform === 'win32' ? project.toUpperCase() : project, home]);
  const rows: Buffer[] = [];
  function add(folder: string, at: number, state = 1, status = 'DONE') {
    const thread = randomUUID();
    rows.unshift(summary(thread, pathToFileURL(folder).href, { at, state }));
    transcript(thread, input('可读', { created_at: new Date(at).toISOString(), status }));
    return thread;
  }
  const recent = add(other, now, 2);
  const ids = Array.from({ length: 9 }, (_, i) => add(project, old - i * 1000));
  const second = add(home, old - 10_000);
  const excluded = [ids[8], add(other, old), add(path.join(project, 'child'), old), add(project, old, 2),
    add(home, old, 1, 'RUNNING')];
  writeFileSync(index, Buffer.concat(rows));
  assert.deepEqual((await poll()).map(row => row.thread), [recent]);
  const read = createSource(home, projects);
  const discovered = await read();
  assert.deepEqual(discovered.map(row => row.thread), [recent, ...ids.slice(0, 8), second]);
  assert(discovered.slice(1).every(row => !row.live && row.status === '空闲' && row.at <= old));
  for (const id of excluded) assert.deepEqual(await conversation(home, id, undefined, { projects }), { messages: [] });
  assert.deepEqual(await conversation(home, second), { messages: [] });
  assert.deepEqual(await conversation(home, second, undefined, { projects: new Set(['.', home.slice(2)]) }), { messages: [] });
  assert.deepEqual((await conversation(home, ids[7], undefined, { projects })).messages.map(m => m.text), ['可读']);
  projects.clear();
  assert.deepEqual((await read()).map(row => row.thread), [recent]);
  projects.add(home);
  assert.deepEqual((await read()).map(row => row.thread), [recent, second]);
  t.mock.method(Date, 'now', () => now + 301_000);
  assert.deepEqual((await read()).map(row => row.thread), [second]);
  assert.deepEqual(await poll(), []);
});

test('M1.9 shows only verified member posts and exact mentions, including earlier pages', async (t) => {
  const { home, brain, transcript, index } = setup(t);
  const root = randomUUID(),
    child = randomUUID(),
    other = randomUUID();
  writeFileSync(index, summary(child, pathToFileURL(home).href, { root, swarm: true }));
  const tool = (text: string) =>
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      status: 'DONE',
      created_at: new Date().toISOString(),
      thinking: 'hidden',
      tool_calls: [{ name: 'post_message', args: { text } }],
    }) + '\n';
  const file = transcript(child, event());
  writeFileSync(
    path.join(path.dirname(file), 'transcript_full.jsonl'),
    tool('done') + tool('unpublished') + tool('hidden') + input('question'),
  );
  const dir = path.join(brain, root, '.system_generated', 'swarm');
  mkdirSync(dir, { recursive: true });
  const save = (name: string, value: unknown) => writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value));
  save('swarm', { swarm_id: root });
  const people = {
    coordinator: { conversation_id: root },
    dev: { conversation_id: child },
    dev2: { conversation_id: other },
  };
  save('members', { members: people });
  const posts = Array.from({ length: 45 }, (_, i) => ({ agent: 'coordinator', text: '@dev task ' + i }));
  posts.push(
    { agent: 'dev2', text: '@dev2 unrelated' },
    { agent: 'dev', text: 'absent' },
    { agent: 'dev', text: 'done' },
    { agent: 'dev', text: 'hidden' },
  );
  const date = new Date(Date.now() - 120000);
  const time = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ');
  const board =
    posts
      .map((p, i) => JSON.stringify({ ...p, seq: i + 1, time, ...(p.text === 'hidden' ? { hidden: true } : {}) }))
      .join('\n') + '\n';
  writeFileSync(path.join(dir, 'board.jsonl'), board + '{"seq":');
  const first = await conversation(home, child);
  assert.equal(first.history, 'swarm');
  assert.equal(first.messages.length, 40);
  assert.ok(first.before);
  const old = await conversation(home, child, first.before);
  assert.equal(old.before, undefined);
  const msgs = [...old.messages, ...first.messages];
  assert.equal(msgs.filter((m) => m.board === 'mention').length, 45);
  assert.deepEqual(
    msgs.map((m) => m.text),
    [...posts.slice(0, 45).map((p) => p.text), 'done', 'question'],
  );
  assert.equal(msgs.at(-2)?.board, 'member');
  save('members', { members: { ...people, alias: people.dev } });
  assert.deepEqual((await conversation(home, child, first.before)).messages, []);
  assert.deepEqual(
    (await conversation(home, child)).messages.map((m) => m.text),
    ['question'],
  );
  save('members', { members: people });
  save('swarm', { swarm_id: other });
  assert.equal((await conversation(home, child)).history, 'partial');
});

test('M1.8 confirms public Antigravity replies by UTF-8 offsets, conversation, exact step, role and text', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { home, index, transcript } = setup(t);
  const thread = randomUUID(),
    other = randomUUID();
  writeFileSync(index, summary(thread, pathToFileURL(home).href));
  const file = transcript(thread, input('新消息'));
  const full = path.join(path.dirname(file), 'transcript_full.jsonl');
  const reply = (step_index: number, content: string, fields = {}) =>
    input(content, {
      step_index,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      thinking: 'never include private reasoning',
      ...fields,
    });
  writeFileSync(
    full,
    input('问题', { step_index: 0 }) +
      reply(1, '你好 🌟') +
      reply(2, '第二行\n结论') +
      reply(3, '不一致') +
      reply(4, '内部', { hidden: true }) +
      reply(5, '其他会话') +
      reply(6, '仅用户列') +
      reply(7, '不完整', { is_complete_response: false }) +
      reply(8, '完成', { tool_calls: [{ name: 'x', args: { content: 'private' } }] }),
  );
  using db = new DatabaseSync(path.join(home, 'antigravity', 'conversation_summaries.db'));
  db.exec(
    'CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id,archived,chunk_index,chunk_first_step,chunk_last_step,user_step_byte_offsets,agent_step_byte_offsets,user_body,agent_body)',
  );
  function add(id: string, parts: [number, string][]) {
    let text = '';
    const offsets = parts.map(([step, body]) => {
      const start = Buffer.byteLength(text);
      text += body + '\n';
      return [step, start];
    });
    db.prepare('INSERT INTO conversations_fts VALUES(?,0,0,0,8,?,?,?,?)').run(
      id,
      '[[0,0],[6,7]]',
      Buffer.from(JSON.stringify(offsets)),
      '问题\n仅用户列',
      text,
    );
  }
  add(thread, [
    [1, '你好 🌟'],
    [2, '第二行\n结论'],
    [3, '公开版本'],
    [4, '内部'],
    [7, '不完整'],
    [8, '完成'],
  ]);
  add(other, [[5, '其他会话']]);
  const page = await conversation(home, thread);
  assert.equal(page.history, 'desktop');
  assert.deepEqual(
    page.messages.map((m) => m.text),
    ['问题', '你好 🌟', '第二行\n结论', '完成'],
  );
  db.prepare("UPDATE conversations_fts SET agent_step_byte_offsets='[[1,1]]' WHERE conversation_id=?").run(thread);
  const fallback = await conversation(home, thread);
  assert.equal(fallback.history, 'partial');
  assert.deepEqual(
    fallback.messages.map((m) => m.text),
    ['问题'],
  );
  db.exec('DROP TABLE conversations_fts');
  assert.deepEqual(
    (await conversation(home, thread)).messages.map((m) => m.text),
    ['问题'],
  );
});

test('M1.8 never applies a full transcript cursor to the compact file', async (t) => {
  const { home, index, transcript } = setup(t);
  const id = randomUUID();
  writeFileSync(index, summary(id, pathToFileURL(home).href));
  const file = transcript(id, input('compact').repeat(55));
  const full = path.join(path.dirname(file), 'transcript_full.jsonl');
  writeFileSync(full, Array.from({ length: 43 }, (_, i) => input('full ' + i, { step_index: i })).join(''));
  const page = await conversation(home, id);
  assert.equal(page.messages.length, 40);
  assert.ok(page.before);
  assert.deepEqual(
    (await conversation(home, id, page.before)).messages.map((m) => m.text),
    ['full 0', 'full 1', 'full 2'],
  );
  unlinkSync(full);
  assert.deepEqual(await conversation(home, id, page.before), { messages: [] });
  assert.equal((await conversation(home, id)).messages[0].text, 'compact');
});

test('M1.8 keeps idle teammates with a selected family and checks parent identity and termination on each scan', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { home, index, transcript } = setup(t);
  const at = Date.now() - 600000,
    root = randomUUID(),
    uri = pathToFileURL(home).href;
  const ids = Array.from({ length: 10 }, () => randomUUID());
  using db = new DatabaseSync(path.join(home, 'antigravity', 'conversation_summaries.db'));
  db.exec(
    'CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,parent_conversation_id TEXT,killed INTEGER)',
  );
  for (const id of ids) {
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,0)').run(id, root);
    transcript(id, event(at));
  }
  transcript(root, event(at));
  writeFileSync(
    index,
    Buffer.concat([
      summary(root, uri, { at, state: 1 }),
      ...ids.map((id) => summary(id, uri, { root, at, state: 1, swarm: true })),
    ]),
  );
  const source = createSource(home, new Set([home]));
  const found = await source();
  assert.equal(found.length, 11);
  assert.ok(found.every((r) => !r.blocked && !('parent' in r)));
  db.prepare('UPDATE conversation_summaries SET killed=1 WHERE conversation_id=?').run(ids[0]);
  db.prepare('UPDATE conversation_summaries SET parent_conversation_id=? WHERE conversation_id=?').run(
    randomUUID(),
    ids[1],
  );
  assert.equal((await source()).length, 9);
});
