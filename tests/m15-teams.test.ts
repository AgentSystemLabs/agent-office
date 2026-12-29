import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createSource } from '../src/server/discovery/teams.js';

const [major, minor] = process.versions.node.split('.').map(Number);
const skip = major < 22 || (major === 22 && minor < 12);
const id = 'sw_0123456789abcdef';
const owner = 'a'.repeat(64), thread = 'b'.repeat(64);

async function fixture(t: TestContext) {
  const { DatabaseSync } = await import('node:sqlite');
  const home = mkdtempSync(path.join(tmpdir(), 'm15-swarm-'));
  const project = path.join(home, '项目 A');
  const scan = createSource(home);
  const file = path.join(home, 'swarm', 'boards.sqlite');
  assert.deepEqual(await scan(), []);
  assert.equal(existsSync(file), false);
  mkdirSync(path.dirname(file));
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE boards(id TEXT PRIMARY KEY, root TEXT, state TEXT, updated INTEGER, doc TEXT)');
  const now = Date.now();
  const board = { id, owner, workspace: project, schemaVersion: 2, state: 'running', updated: now,
    goal: 'private', members: [] as object[], tasks: [] as object[] };
  function save(data: typeof board, root = data.workspace) {
    db.prepare('INSERT OR REPLACE INTO boards VALUES(?,?,?,?,?)').run(data.id,
      process.platform === 'win32' ? root.toLowerCase() : root, data.state, data.updated, JSON.stringify(data));
  }
  return { home, project, file, now, scan, db, board, save };
}

test('Swarm discovers local teams by project and only projects public activity plus correlation hashes', { skip }, async t => {
  const { home, project, file, now, scan, board, save } = await fixture(t);
  const member = { name: 'worker', thread, state: 'working', updated: now - 600_000, brief: 'private' };
  const task = { id: 'build', state: 'working', updated: now - 1000, assignee: 'worker', evidence: ['private'] };
  board.members = [member, { ...member, name: 'swi_private' }, { ...member, name: 'former', state: 'retired' },
    { ...member, name: 'later', state: 'invited', invitation: 'private' },
    { ...member, name: 'silent', thread: 'c'.repeat(64) }];
  board.tasks = [task, { ...task, id: 'sk-private' }, { ...task, id: 'private', state: 'retired' },
    { ...task, id: 'prior', state: 'submitted', updated: now }];
  save(board);
  const other = path.join(home, '项目 B');
  save({ ...board, id: 'sw_0000000000000001', workspace: other, owner: 'd'.repeat(64), members: [], tasks: [] });
  const before = readFileSync(file);
  const rows = await scan();
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.find(r => r.name === 'worker'), {
    id: id + '-worker', root: id, project, provider: 'codex', source: 'swarm', name: 'worker',
    status: '工作中', detail: 'Swarm · abcdef · build', thread, at: task.updated, live: true,
  });
  assert.equal(rows.find(r => r.name === 'silent')?.live, false);
  assert.equal(rows.find(r => r.name === 'silent')?.status, '暂无更新');
  assert.equal(rows.find(r => r.name === 'silent')?.at, member.updated);
  assert.equal(rows.find(r => r.thread === owner)?.live, false);
  assert.equal(rows.filter(r => r.project === other).length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /private|prior/);
  assert.deepEqual(readFileSync(file), before);
});

test('Swarm shows the assigned public work, results and review without private instructions or artifact paths', { skip }, async t => {
  const { now, scan, board, save } = await fixture(t);
  const worker = { name: 'worker', state: 'working', updated: now - 3000, thread, brief: 'private', summary: 'private' };
  board.members = [worker, { name: 'verifier', role: 'verifier', state: 'passed', updated: now,
    thread: 'd'.repeat(64), summary: '复核通过，未发现重复工位。', evidence: ['private'] }];
  const task = { assignee: 'worker', state: 'working', updated: now, evidence: ['private'] };
  board.tasks = [
    { ...task, id: 'seats', state: 'submitted', updated: now - 2000, summary: '完成座位分配。', artifacts: [
      'private/rooms.ts', 'private\\rooms.test.ts', 'swi_private12345', { value: 'private' },
    ] },
    { ...task, id: 'rooms', brief: '为每个项目分配办公室。private', summary: '正在核对项目路径。' },
    { ...task, id: 'bad', summary: 'password=private', brief: { text: 'private' } },
    { ...task, id: 'stopped', state: 'retired', summary: 'private' },
    { ...task, id: 'unrelated', assignee: 'other', summary: 'private' },
  ];
  save(board);
  const rows = await scan();
  assert.deepEqual(rows.find(r => r.name === 'worker')?.steps, [
    { at: now, kind: 'progress', text: '正在核对项目路径。' },
    { at: now, kind: 'task', text: '为每个项目分配办公室。' },
    { at: now - 2000, kind: 'result', text: '完成座位分配。' },
    { at: now - 2000, kind: 'file', text: 'rooms.ts' },
    { at: now - 2000, kind: 'file', text: 'rooms.test.ts' },
  ]);
  assert.deepEqual(rows.find(r => r.name === 'verifier')?.steps, [
    { at: now, kind: 'result', text: '复核通过，未发现重复工位。' },
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /private/);

  board.tasks = Array.from({ length: 15 }, (_, i) => ({
    ...task, id: 'task' + i, updated: now - 15 + i, summary: '更新 ' + i,
  }));
  save(board);
  const steps = (await scan()).find(r => r.name === 'worker')?.steps;
  assert.equal(steps?.length, 12);
  assert.equal(steps?.[0].text, '更新 14');
  assert.equal(steps?.at(-1)?.text, '更新 3');
});

test('Swarm excludes command lines and code from tasks, progress and review notes', { skip }, async t => {
  const { now, scan, board, save } = await fixture(t);
  board.members = [
    { name: 'worker', state: 'working', updated: now, thread },
    { name: 'verifier', role: 'verifier', state: 'passed', thread: 'c'.repeat(64), updated: now,
      summary: '复核脚本\n```js\nconsole.log("example")\n```' },
  ];
  board.tasks = [{ id: 'build', assignee: 'worker', state: 'working', updated: now,
    brief: '执行 npm run test --filter sample。', summary: '已执行 npm run build --target demo 调试完成',
    artifacts: ['tools/build.ts'] }];
  save(board);
  const rows = await scan();
  assert.doesNotMatch(JSON.stringify(rows.flatMap(r => r.steps ?? [])), /npm run|--filter|--target|console\.log|```/);
  assert.ok(rows.find(r => r.name === 'worker')?.steps?.some(s => s.kind === 'file' && s.text === 'build.ts'));
});

test('Swarm retains quiet teams for thread matching, drops closed or inconsistent boards and recovers after errors', { skip }, async t => {
  const { now, db, scan, board, save } = await fixture(t);
  for (const state of ['paused', 'finished', 'stopped']) {
    save({ ...board, state });
    assert.deepEqual(await scan(), []);
  }
  const updated = now - 600_000;
  save({ ...board, updated, members: [{ name: 'worker', state: 'working', updated, thread }] });
  assert.deepEqual((await scan()).map(r => [r.thread, r.at, r.live]), [[owner, updated, false], [thread, updated, false]]);
  save({ ...board, updated: now + 600_000 });
  assert.deepEqual(await scan(), []);
  save(board, path.dirname(board.workspace));
  assert.deepEqual(await scan(), []);
  save(board);
  db.prepare("INSERT INTO boards VALUES('broken', ?, 'running', ?, '{')").run(board.workspace, now);
  assert.equal((await scan()).length, 1);
  db.exec('ALTER TABLE boards RENAME TO unavailable');
  await assert.rejects(scan(), /no such table/);
  db.exec('ALTER TABLE unavailable RENAME TO boards');
  assert.equal((await scan()).length, 1);
});

test('Swarm observes committed changes without blocking a live WAL writer', { skip }, async t => {
  const { db, now, scan, board, save } = await fixture(t);
  db.exec('PRAGMA journal_mode=WAL');
  const worker = { name: 'worker', state: 'working', updated: now, thread };
  board.members = [worker];
  save(board);
  db.exec('BEGIN IMMEDIATE');
  worker.state = 'submitted';
  save(board);
  assert.equal((await scan()).find(r => r.thread === thread)?.live, true);
  db.exec('COMMIT');
  const updated = (await scan()).find(r => r.thread === thread);
  assert.equal(updated?.live, false);
  assert.equal(updated?.status, '已提交');
  save({ ...board, state: 'finished' });
  assert.deepEqual(await scan(), []);
});
