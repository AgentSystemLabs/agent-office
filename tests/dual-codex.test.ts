import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { CodexSelection } from '../src/server/codex-selection.js';
import { prepareCodexWorker } from '../src/server/codex-environments.js';
import path from 'node:path';
import type { Pty, PtyExit, SpawnOpts } from '../src/server/ptys.js';
import { Ledger } from '../src/server/usage.js';
import { WorkerManager, type WorkerEvents } from '../src/server/workers.js';
import { modelBadge } from '../src/client/ui/provider.js';

test('a Codex worker badge shows the model its session reports after a terminal model switch', () => {
  assert.equal(modelBadge('codex-fly', 'gpt-6.1-sol', 'low', 'gpt-6.2-sol'), 'gpt-6.2-sol · Low');
});

test('concurrent Codex employees each keep their own home and resume only their own session', async (t) => {
  const watches = t.mock.method(CodexSelection.prototype,'watch');
  const root = mkdtempSync(path.join(tmpdir(), 'office-dual-codex-'));
  const data = path.join(root, 'data');
  mkdirSync(data);
  const launches: { opts: SpawnOpts; exit?: (event: PtyExit) => void }[] = [];
  const previous = Object.getOwnPropertyDescriptor(process.env, 'AGENT_OFFICE_CODEX_BINARY');
  const homes = path.join(root, 'homes');
  const previousHomes = process.env.AGENT_OFFICE_WORKER_HOMES;
  process.env.AGENT_OFFICE_WORKER_HOMES = homes;
  process.env.AGENT_OFFICE_CODEX_BINARY = process.execPath;
  t.after(() => {
    if (previousHomes === undefined) delete process.env.AGENT_OFFICE_WORKER_HOMES;
    else process.env.AGENT_OFFICE_WORKER_HOMES = previousHomes;
    if (previous?.value === undefined) delete process.env.AGENT_OFFICE_CODEX_BINARY;
    else process.env.AGENT_OFFICE_CODEX_BINARY = previous.value;
    rmSync(root, { recursive: true, force: true });
  });
  const updates = new Map<string, string | undefined>();
  const events: WorkerEvents = { update(info) { updates.set(info.id, info.model); }, remove() {}, data() {}, screen() {}, toast() {} };
  const open = () => {
    const manager = new WorkerManager(root, data, process.execPath, [], { url: 'http://127.0.0.1:1', token: '' }, events, new Ledger(data, { pauseHiring: false }, () => {}, () => {}));
    (manager as unknown as { host: unknown }).host = {
      spawn(opts: SpawnOpts): Pty {
        const launch: (typeof launches)[number] = { opts };
        launches.push(launch);
        return { pid: launches.length, write() {}, resize() {}, kill() { launch.exit?.({ exitCode: 0 }); }, onData() {}, onExit(cb) { launch.exit = cb; } };
      },
      stop() {},
      detach() {},
    };
    return manager;
  };
  const workers = open();
  const plus = workers.spawn('desk-1', 'Tester', undefined, false, 'agent', 'codex-plus', 'plus-model', 'high');
  const fly = workers.spawn('desk-2', 'Tester', undefined, false, 'agent', 'codex-fly', 'fly-model', 'low');
  assert.ok(plus && typeof plus === 'object');
  assert.ok(fly && typeof fly === 'object');
  const plus2 = workers.spawn('desk-3', 'Tester', undefined, false, 'agent', 'codex-plus', 'other-plus', 'medium');
  const fly2 = workers.spawn('desk-4', 'Tester', undefined, false, 'agent', 'codex-fly', 'other-fly', 'high');
  assert.ok(plus2 && typeof plus2 === 'object' && fly2 && typeof fly2 === 'object');
  assert.equal(launches.length, 4);
  assert.equal(new Set(launches.map(l => l.opts.env.CODEX_HOME)).size, 4);
  assert.throws(() => prepareCodexWorker('codex-plus', '../other', {}));
  assert.ok(launches[0].opts.args.includes('openai_base_url="https://chatgpt.com/backend-api/codex"'));
  const rows = [
    { worker: plus, launch: launches[0], provider: 'codex-plus', model: 'plus-model', effort: 'high', session: 'plus-session', route: 'model_provider="openai"' },
    { worker: fly, launch: launches[1], provider: 'codex-fly', model: 'fly-model', effort: 'low', session: 'fly-session', route: 'model_provider="proxy"' },
    { worker: plus2, launch: launches[2], provider: 'codex-plus', model: 'other-plus', effort: 'medium', session: 'plus-session-2', route: 'model_provider="openai"' },
    { worker: fly2, launch: launches[3], provider: 'codex-fly', model: 'other-fly', effort: 'high', session: 'fly-session-2', route: 'model_provider="proxy"' },
  ];
  for (const { worker, launch, provider, model, effort, session, route } of rows) {
    const { env, args } = launch.opts;
    assert.equal(env.CODEX_HOME, path.join(homes, provider, worker.id));
    assert.deepEqual(readdirSync(env.CODEX_HOME), []);
    writeFileSync(path.join(env.CODEX_HOME, 'marker'), worker.id);
    assert.ok(args.includes('cli_auth_credentials_store="file"'));
    assert.ok(args.includes(provider === 'codex-fly' ? 'forced_login_method="api"' : 'forced_login_method="chatgpt"'));
    assert.ok(!args.some(arg => arg.includes(env.AGENT_OFFICE_HOOK_TOKEN)));
    assert.equal(workers.handleCodexHook(worker.id, 'not-a-hook-token', 'Stop', { session_id: session }), false);
    assert.ok(!Object.keys(env).some((key) => key.toUpperCase() === 'OPENAI_API_KEY'));
    assert.equal(args[args.indexOf('--model') + 1], model);
    assert.ok(args.includes('model_reasoning_effort="' + effort + '"'));
    assert.ok(args.includes(route));
    assert.ok(args.includes('sandbox_workspace_write.network_access=false'));
    assert.equal(workers.handleCodexHook(worker.id, env.AGENT_OFFICE_HOOK_TOKEN, 'SessionStart', { session_id: session }), true);
    assert.equal(workers.get(worker.id)?.status, 'idle');
  }
  // Two employees change models in parallel. Neither colleague on the same provider should move.
  for (const row of rows.slice(0, 2)) {
    const { worker, launch, session } = row;
    const payload = { session_id: session, model: row.model + '-next', model_reasoning_effort: 'minimal' };
    const token = launch.opts.env.AGENT_OFFICE_HOOK_TOKEN;
    assert.equal(workers.handleCodexHook(worker.id, token, 'UserPromptSubmit', { ...payload, session_id: 'wrong' }), false);
    assert.equal(workers.get(worker.id)?.model, row.model);
    assert.equal(workers.handleCodexHook(worker.id, token, 'UserPromptSubmit', { session_id: session }), true);
    // No status transition to trigger an update when the working employee gets this native report.
    assert.equal(workers.get(worker.id)?.status, 'working');
    assert.equal(workers.handleCodexHook(worker.id, token, 'PreToolUse', payload), true);
    assert.equal(workers.get(worker.id)?.status, 'working');
    assert.equal(updates.get(worker.id), payload.model);
    row.model = payload.model;
    row.effort = payload.model_reasoning_effort;
    assert.equal(workers.get(worker.id)?.model, row.model);
    assert.equal(workers.get(worker.id)?.effort, row.effort);
    assert.equal(workers.handleCodexHook(worker.id, token, 'Stop', { session_id: session }), true);
  }
  for (const [index, { worker, launch, session, route, model, effort }] of rows.entries()) {
    launch.exit?.({ exitCode: 0 });
    assert.equal(workers.resume(worker.id), undefined);
    const resumed = launches[index + rows.length].opts;
    assert.deepEqual(resumed.args.slice(-2), ['resume', session]);
    assert.equal(resumed.args[resumed.args.indexOf('--model') + 1], model);
    assert.ok(resumed.args.includes('model_reasoning_effort="' + effort + '"'));
    assert.equal(resumed.env.CODEX_HOME, launch.opts.env.CODEX_HOME);
    assert.deepEqual(readdirSync(resumed.env.CODEX_HOME), ['marker']);
    assert.ok(resumed.args.includes(route));
    assert.notEqual(resumed.env.AGENT_OFFICE_HOOK_TOKEN, launch.opts.env.AGENT_OFFICE_HOOK_TOKEN);
  }
  workers.shutdown();
  const restored = open();
  for (const { worker, provider, model, effort, session } of rows) {
    const saved = restored.get(worker.id);
    assert.deepEqual([saved?.provider, saved?.model, saved?.effort, saved?.sessionId], [provider, model, effort, session]);
  }
  restored.shutdown();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(watches.mock.callCount(), 0, 'no delayed watchers after shutdown');
});
