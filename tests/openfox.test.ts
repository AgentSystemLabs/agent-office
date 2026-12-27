import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOpenFox } from '../src/server/openfox/index.js';
import { extractPortFromCommand, cleanServiceName, parseCompactTableString } from '../src/server/openfox/services.js';
import { OpenFoxClient } from '../src/server/openfox/client.js';
import { OpenFoxQueueAdapter } from '../src/server/openfox/queue.js';
import { openfox } from '../src/server/providers/openfox.js';
import { PROVIDER_META } from '../src/shared/providers.js';

function fakeOpenFox(answers: Record<string, unknown>): Promise<{ port: number; close(): Promise<void>; server: Server }> {
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    const key = `${req.method} ${url.split('?')[0]}`;
    const answer = answers[key] ?? (req.method === 'POST' ? { task: { id: 't1' }, project: { id: 'p1' } } : {});
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        port,
        server,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

test('OpenFox projects become floors, starred first', async () => {
  const fake = await fakeOpenFox({
    'GET /api/projects': {
      projects: [
        { id: 'a', name: 'alpha', workdir: '/code/alpha' },
        { id: 'b', name: 'beta', workdir: '/code/beta', starred: true },
      ],
    },
  });
  process.env.OPENFOX_PORT = String(fake.port);
  process.env.OPENFOX_TOKEN = 'tok';
  try {
    const openfox = createOpenFox();
    const floors = await openfox.floors.listFloors();
    assert.equal(floors.length, 2);
    assert.equal(floors[0]?.id, 'b');
    assert.equal(floors[1]?.id, 'a');
    assert.equal(floors[0]?.addedBy, 'openfox');
    assert.equal(floors[0]?.dir, '/code/beta');
    assert.ok(floors[0]?.url?.includes('/p/b/new'));
  } finally {
    delete process.env.OPENFOX_PORT;
    delete process.env.OPENFOX_TOKEN;
    await fake.close();
  }
});

test('OpenFox projects sort like its own dropdown: favorites first (isStarred), then alphabetical', async () => {
  const fake = await fakeOpenFox({
    'GET /api/projects': {
      projects: [
        { id: 'a', name: 'Stuart', workdir: '/code/Stuart', isStarred: false },
        { id: 'b', name: 'zendure-cloudless', workdir: '/code/zendure-cloudless', isStarred: false },
        { id: 'c', name: 'openfox-multiprojet', workdir: '/code/openfox-multiprojet', isStarred: true },
        { id: 'd', name: 'GpatFlutter', workdir: '/code/GpatFlutter', isStarred: true },
        { id: 'e', name: 'bumper', workdir: '/code/bumper', isStarred: false },
      ],
    },
  });
  process.env.OPENFOX_PORT = String(fake.port);
  process.env.OPENFOX_TOKEN = 'tok';
  try {
    const openfox = createOpenFox();
    const floors = await openfox.floors.listFloors();
    assert.deepEqual(
      floors.map((f) => f.name),
      ['GpatFlutter', 'openfox-multiprojet', 'bumper', 'Stuart', 'zendure-cloudless'],
    );
  } finally {
    delete process.env.OPENFOX_PORT;
    delete process.env.OPENFOX_TOKEN;
    await fake.close();
  }
});

test('OpenFox tasks map to issues', async () => {
  const fake = await fakeOpenFox({
    'GET /api/projects/p1/tasks': {
      tasks: [
        { id: 't1', title: 'Task 1', prompt: 'do it', status: 'todo' },
        { id: 't2', title: 'Task 2', prompt: 'in progress', status: 'in_progress', boundSessionId: 's1' },
        { id: 't3', title: 'Task 3', prompt: 'finished task', status: 'done' },
      ],
    },
  });
  process.env.OPENFOX_PORT = String(fake.port);
  try {
    const openfox = createOpenFox();
    const issues = await openfox.issues.listIssues({ id: 'p1', dir: '/code/p1' });
    assert.equal(issues.length, 3);
    assert.equal(issues[0]?.title, 'Task 1');
    assert.equal(issues[0]?.state, 'OPEN');
    assert.equal(issues[0]?.taken, false);
    assert.equal(issues[1]?.taken, true);
    assert.deepEqual(issues[1]?.assignees, ['s1']);
    assert.equal(issues[2]?.state, 'CLOSED');
  } finally {
    delete process.env.OPENFOX_PORT;
    await fake.close();
  }
});

test('OpenFox lists its dev server on a floor\'s Services board', async () => {
  const fake = await fakeOpenFox({
    'GET /api/dev-server': { status: 'running', port: 5173, url: 'http://localhost:5173' },
  });
  process.env.OPENFOX_PORT = String(fake.port);
  try {
    const openfox = createOpenFox();
    const services = await openfox.services.listServices({ id: 'p1', dir: '/code/p1' });
    assert.equal(services.length, 1);
    assert.equal(services[0]?.port, 5173);
    assert.equal(services[0]?.workerId, 'dev-server');
  } finally {
    delete process.env.OPENFOX_PORT;
    await fake.close();
  }
});

test('OpenFox provider sends no forced mode, resumes and reports through Claude hooks', () => {
  assert.equal(openfox.id, 'openfox');
  assert.equal(openfox.hooksAs, 'claude');
  const plan = openfox.launch({
    h: { info: {} } as never,
    args: ['bin/agent.js'],
    prompt: 'hello world',
    resumeSessionId: 'sess-123',
    cwd: '/code/test',
    setup: undefined,
  });
  // The server picks the session agent; forcing a mode here would silently upgrade a read-only worker to write tools.
  assert.deepEqual(plan.args, ['bin/agent.js', '--resume', 'sess-123', '--', 'hello world']);
  assert.equal(plan.env, undefined);
});

test('OpenFox provider metadata is complete and takes no model or effort', () => {
  const meta = PROVIDER_META.openfox!;
  assert.equal(meta.name, 'OpenFox');
  assert.equal(meta.label, 'OpenFox');
  assert.equal(meta.bin, 'openfox');
  assert.deepEqual([...(meta.bins ?? [])], ['openfox', 'agent']);
  assert.equal(meta.matchesCommand?.('/Users/me/agent-office-plugins/agentoffice-openfox/dist/agent.js'), true);
  assert.equal(meta.matchesCommand?.('agent.js'), true);
  assert.equal(meta.matchesCommand?.('openfox'), true);
  assert.equal(meta.matchesCommand?.('/usr/local/bin/openfox'), true);
  assert.equal(meta.matchesCommand?.('/usr/local/bin/claude'), false);
  assert.equal(meta.matchesCommand?.('codex'), false);
  assert.equal(meta.models, undefined);
  assert.equal(meta.takesEffort, undefined);
});

test('extractPortFromCommand parses ports from environment variables and flags', () => {
  assert.equal(extractPortFromCommand('OPENFOX_PORT=10471 npm run dev'), 10471);
  assert.equal(extractPortFromCommand('PORT=3000 node server.js'), 3000);
  assert.equal(extractPortFromCommand('npm run dev -- --port 5173'), 5173);
  assert.equal(extractPortFromCommand('vite -p 8080'), 8080);
  assert.equal(extractPortFromCommand('http://localhost:4000'), 4000);
  assert.equal(extractPortFromCommand('npm run dev'), undefined);
});

test('OpenFox multi-repo config is read from the floor\'s .openfox file', async () => {
  // A port nothing answers on: the office falls back to what the floor's .openfox file says.
  process.env.OPENFOX_PORT = '1';
  const testDir = join(tmpdir(), `openfox-test-mr-${Date.now()}`);
  const openfoxDir = join(testDir, '.openfox');
  await mkdir(openfoxDir, { recursive: true });
  const config = {
    projects: [
      { name: 'openfox', path: './openfox', dev: [{ name: 'dev', command: 'OPENFOX_PORT=10471 npm run dev' }] },
      { name: 'agent-office', path: './agent-office', dev: 'PORT=4600 npm run dev' },
    ],
  };
  await writeFile(join(openfoxDir, 'openfox-multi-repo.json'), JSON.stringify(config, null, 2));
  try {
    const openfox = createOpenFox();
    const services = await openfox.services.listServices({ id: 'p1', dir: testDir });
    assert.equal(services.length, 2);
    assert.equal(services[0]?.port, 10471);
    assert.equal(services[0]?.title, 'openfox › dev (Stopped)');
    assert.equal(services[0]?.workerId, 'dev-server-stopped');
    assert.equal(services[1]?.port, 4600);
    assert.equal(services[1]?.title, 'agent-office (Stopped)');
  } finally {
    delete process.env.OPENFOX_PORT;
    await rm(testDir, { recursive: true, force: true });
  }
});

test('OpenFox multi-repo services come back over RPC when OpenFox answers', async () => {
  const testDir = join(tmpdir(), `openfox-test-mr-rpc-${Date.now()}`);
  const openfoxDir = join(testDir, '.openfox');
  await mkdir(openfoxDir, { recursive: true });
  await writeFile(join(openfoxDir, 'openfox-multi-repo.json'), JSON.stringify({ projects: [] }, null, 2));
  const fake = await fakeOpenFox({
    'POST /api/plugins/openfox-multirepo-plugin/rpc/getDevServices': {
      result: {
        services: [
          { id: 'openfox:server:0:dev', name: 'dev', projectName: 'openfox', command: 'OPENFOX_PORT=10471 npm run dev', port: 10471, kind: 'server', status: 'running', logCount: 15 },
          { id: 'backend:server:0:api', name: 'api', projectName: 'backend', command: 'npm run start', port: 8000, kind: 'server', status: 'stopped', logCount: 0 },
        ],
      },
    },
  });
  process.env.OPENFOX_PORT = String(fake.port);
  try {
    const openfox = createOpenFox();
    const services = await openfox.services.listServices({ id: 'p1', dir: testDir });
    assert.equal(services.length, 2);
    assert.equal(services[0]?.port, 10471);
    assert.equal(services[0]?.title, 'openfox › dev (Running)');
    assert.equal(services[0]?.workerId, 'dev-server');
    assert.equal(services[1]?.port, 8000);
    assert.equal(services[1]?.title, 'backend › api (Stopped)');
    assert.equal(services[1]?.workerId, 'dev-server-stopped');
  } finally {
    delete process.env.OPENFOX_PORT;
    await fake.close();
    await rm(testDir, { recursive: true, force: true });
  }
});

test('OpenFox parses the compact table format and includes commands', async () => {
  const compactSample =
    '[20]{name:string,path:string,dev:json?,commands:json?}\n' +
    'openfox,./openfox,"[{\\"\\"name\\"\\":\\"dev\\",\\"\\"command\\"\\":\\"OPENFOX_PORT=10471 npm run dev\\"}]",\n' +
    'agent-office,./agent-office,,"[{\\"\\"name\\"\\":\\"build\\",\\"\\"command\\":\\"npm run build\\"}]"\n';
  const parsed = parseCompactTableString<any>(compactSample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.name, 'openfox');
  assert.equal(parsed[0]?.dev?.[0]?.command, 'OPENFOX_PORT=10471 npm run dev');
  assert.equal(parsed[1]?.name, 'agent-office');
  assert.equal(parsed[1]?.commands?.[0]?.command, 'npm run build');

  const testDir = join(tmpdir(), `openfox-test-compact-${Date.now()}`);
  const openfoxDir = join(testDir, '.openfox');
  await mkdir(openfoxDir, { recursive: true });
  await writeFile(join(openfoxDir, 'openfox-multi-repo.json'), JSON.stringify({ projects: '[20]{name:string,command:string}\nbuild,npm run build\n' }, null, 2));
  try {
    const openfox = createOpenFox();
    const services = await openfox.services.listServices({ id: 'p1', dir: testDir });
    assert.equal(services[0]?.command, 'npm run build');
  } finally {
    await rm(testDir, { recursive: true, force: true });
  }
});

test('cleanServiceName cleans status suffixes and task tags accurately', () => {
  assert.equal(cleanServiceName('Dev Server (Stopped)'), 'Dev Server');
  assert.equal(cleanServiceName('Dev Server (Running)'), 'Dev Server');
  assert.equal(cleanServiceName('openfox › dev (Stopped)'), 'openfox › dev');
  assert.equal(cleanServiceName('openfox › dev (Running)'), 'openfox › dev');
  assert.equal(cleanServiceName('agent-office › build [task] (Ready)'), 'agent-office › build');
  assert.equal(cleanServiceName(undefined), undefined);
});

test('OpenFox services start, stop and read logs through the right endpoints', async () => {
  const calls: string[] = [];
  const fake = await fakeOpenFox({
    'POST /api/dev-server/start': { success: true },
    'POST /api/dev-server/stop': { success: true },
    'GET /api/dev-server/logs': { logs: ['log line 1', 'log line 2'] },
  });
  fake.server.on('request', (req) => {
    calls.push(`${req.method} ${req.url?.split('?')[0]}`);
  });
  process.env.OPENFOX_PORT = String(fake.port);
  try {
    const openfox = createOpenFox();
    await openfox.services.startService({ id: 'p1', dir: '/test/single' });
    assert.ok(calls.includes('POST /api/dev-server/start'));
    await openfox.services.stopService({ id: 'p1', dir: '/test/single' });
    assert.ok(calls.includes('POST /api/dev-server/stop'));
    const logs = await openfox.services.getServiceLogs({ id: 'p1', dir: '/test/single' });
    assert.deepEqual(logs, ['log line 1', 'log line 2']);
  } finally {
    delete process.env.OPENFOX_PORT;
    await fake.close();
  }
});

test('OpenFox floors decorate floor info and create projects', async () => {
  const fake = await fakeOpenFox({
    'POST /api/projects': { project: { id: 'p-new', name: 'my-project', workdir: '/path/my-project' } },
  });
  process.env.OPENFOX_PORT = String(fake.port);
  try {
    const openfox = createOpenFox();
    const info: any = { id: 'p1', name: 'p1', repo: 'owner/repo' };
    openfox.floors.decorateFloorInfo({ id: 'p1', dir: '/test' }, info);
    assert.equal(info.externalId, 'p1');
    assert.equal(info.repo, undefined);
    assert.ok(info.url.includes('/p/p1/new'));
    const res = await openfox.floors.createFloor({ repo: 'owner/new-repo', dir: '/tmp/new-repo' });
    assert.ok(res);
    assert.equal(res.name, 'my-project');
    assert.equal(res.dir, '/path/my-project');
  } finally {
    delete process.env.OPENFOX_PORT;
    await fake.close();
  }
});

test('OpenFox queue adapter lists tasks and deletes them', async () => {
  const deletedTasks: string[] = [];
  const fake = await fakeOpenFox({
    'GET /api/projects/p1/tasks': {
      tasks: [
        { id: 't1', title: 'Task Todo', prompt: 'prompt 1', status: 'todo' },
        { id: 't2', title: 'Task Running', prompt: 'prompt 2', status: 'in_progress', boundSessionId: 'sess-1' },
        { id: 't3', title: 'Task Done', prompt: 'prompt 3', status: 'done' },
      ],
    },
    'DELETE /api/projects/p1/tasks/t1': { success: true },
  });
  fake.server.on('request', (req) => {
    if (req.method === 'DELETE') deletedTasks.push(req.url ?? '');
  });
  process.env.OPENFOX_PORT = String(fake.port);
  try {
    const client = new OpenFoxClient();
    const adapter = new OpenFoxQueueAdapter(client);
    const tasks = await adapter.listTasks({ id: 'p1', dir: '/code' });
    assert.equal(tasks.length, 3);
    assert.equal(tasks[0]?.id, 't1');
    assert.equal(tasks[0]?.status, 'queued');
    assert.equal(tasks[1]?.id, 't2');
    assert.equal(tasks[1]?.status, 'running');
    assert.equal(tasks[1]?.workerId, 'sess-1');
    assert.equal(tasks[2]?.id, 't3');
    assert.equal(tasks[2]?.status, 'done');
    await adapter.onTaskDeleted({ id: 'p1', dir: '/code' }, 't1');
    assert.ok(deletedTasks.some((u) => u.includes('/api/projects/p1/tasks/t1')));
  } finally {
    delete process.env.OPENFOX_PORT;
    await fake.close();
  }
});

test('OpenFoxClient sets a session mode and creates a session', async () => {
  const calls: Array<{ method: string; url: string; body?: any }> = [];
  const fakeServer = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsedBody = body ? JSON.parse(body) : undefined;
      calls.push({ method: req.method ?? '', url: req.url ?? '', body: parsedBody });
      if (req.method === 'POST' && req.url === '/api/sessions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ session: { id: 'sess-new-123' } }));
        return;
      }
      if (req.method === 'PUT' && req.url === '/api/sessions/sess-new-123/mode') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ session: { id: 'sess-new-123', mode: parsedBody?.mode } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    });
  });
  const port = await new Promise<number>((resolve) => {
    fakeServer.listen(0, '127.0.0.1', () => resolve((fakeServer.address() as AddressInfo).port));
  });
  process.env.OPENFOX_PORT = String(port);
  try {
    const client = new OpenFoxClient();
    assert.equal(await client.setSessionMode('sess-new-123', 'builder'), true);
    assert.ok(calls.some((c) => c.method === 'PUT' && c.url === '/api/sessions/sess-new-123/mode' && c.body?.mode === 'builder'));
    const createdId = await client.createSession('proj-1', undefined, 'builder');
    assert.equal(createdId, 'sess-new-123');
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/sessions' && c.body?.projectId === 'proj-1'));
  } finally {
    delete process.env.OPENFOX_PORT;
    await new Promise<void>((done) => fakeServer.close(() => done()));
  }
});
