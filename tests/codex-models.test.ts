import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { namedCodexLister, type ModelCommandRunner } from '../src/server/models.js';
import { validateWorkerEffort } from '../src/server/agents.js';
import { CodexSelection } from '../src/server/codex-selection.js';
import type { WorkerInfo } from '../src/shared/protocol.js';

function profile(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), 'office-model-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('dual environments list distinct suggestions without presenting bundled proxy fallbacks as provider models', async (t) => {
  const plus = profile(t), fly = profile(t);
  const calls: string[] = [];
  const runner: ModelCommandRunner = async (_, args, { env, cwd }) => {
    assert.ok(env && !Object.keys(env).some((k) => /API_KEY|TOKEN|SECRET/i.test(k)));
    const home = env.CODEX_HOME!;
    calls.push(home);
    assert.ok(home !== plus && home !== fly);
    assert.equal(home, cwd);
    assert.deepEqual(readdirSync(home), []);
    const official = args.includes('model_provider="openai"');
    if (!official) {
      assert.ok(args.includes('model_provider="proxy"'));
      assert.ok(args.includes('model_providers.proxy.requires_openai_auth=false'));
      assert.ok(args.includes('model_providers.proxy.env_key="CODEX_DISCOVERY_DISABLED"'));
    }
    const models: unknown[] = [{ slug: 'bundled' }];
    if (!args.includes('--bundled')) {
      models.push({ slug: official ? 'official' : 'custom', supported_reasoning_levels: ['high', { effort: 'minimal' }, 'bogus', 'none'] });
    }
    return { stdout: JSON.stringify({ models }), stderr: '' };
  };
  const [first, second] = await Promise.all([
    namedCodexLister('codex-plus', plus)('codex', plus, runner),
    namedCodexLister('codex-fly', fly)('codex', fly, runner),
  ]);
  assert.deepEqual(first, [{ id: 'bundled', source: 'cli' }, { id: 'official', efforts: ['none', 'minimal', 'high'], source: 'cli' }]);
  assert.deepEqual(second, [{ id: 'custom', efforts: ['none', 'minimal', 'high'], source: 'cli' }]);
  assert.equal(new Set(calls).size, 3);
  assert.ok(!calls.some((dir) => existsSync(dir)));
  assert.equal(validateWorkerEffort('agent', 'codex-plus', 'none'), undefined);
  assert.equal(validateWorkerEffort('agent', 'codex-fly', 'minimal'), undefined);
  assert.match(validateWorkerEffort('agent', 'claude', 'minimal')!, /Invalid effort/);
});

test('configured catalogues can change, stay provider-scoped and never require credentials or CLI access', async (t) => {
  const home = profile(t);
  const file = path.join(home, 'agent-office-models.json');
  let calls = 0;
  const run: ModelCommandRunner = async () => { calls++; throw new Error('offline'); };
  const list = namedCodexLister('codex-fly', home);
  const set = (efforts: string[]) => writeFileSync(file, JSON.stringify({ provider: 'codex-fly', models: [
    { id: 'bad --arg' }, { id: 'proxy/foo', name: 'Foo', efforts }, { id: 'proxy/foo' },
  ] }));
  set(['xhigh', 'low', 'low', 'unknown']);
  assert.deepEqual(await list('codex', home, run), [{ id: 'proxy/foo', name: 'Foo', efforts: ['low', 'xhigh'], source: 'configured' }]);
  set([]);
  assert.deepEqual((await list('codex', home, run))[0].efforts, []);
  assert.deepEqual(await namedCodexLister('codex-plus', home)('codex', home, run), []);
  const data = [{ id: 'custom', supported_reasoning_levels: [{ effort: 'high' }, 'minimal'] }, { id: 'other' }];
  writeFileSync(file, JSON.stringify({ data }));
  assert.deepEqual(await list('codex', home, run), [
    { id: 'custom', efforts: ['minimal', 'high'], source: 'configured' },
    { id: 'other', source: 'configured' },
  ]);
  assert.deepEqual(await namedCodexLister('codex-plus', home)('codex', home, run), []);
  writeFileSync(file, JSON.stringify({ provider: 'codex-plus', data }));
  assert.deepEqual(await list('codex', home, run), []);
  assert.equal(calls, 0);
});

test('Plus prioritizes its own cache over discovery and never calls it verified', async (t) => {
  const home = profile(t);
  writeFileSync(path.join(home, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'cached' }] }));
  let calls = 0;
  const offline: ModelCommandRunner = async () => { calls++; throw new Error('offline'); };
  assert.deepEqual(await namedCodexLister('codex-plus', home)('codex', home, offline), [{ id: 'cached', source: 'cache' }]);
  assert.equal(calls, 0);
  assert.deepEqual(await namedCodexLister('codex-fly', home)('codex', home, offline), []);
  assert.equal(calls, 1);
});

test('new model and effort survive token-only updates, stale reports and the previous model’s effort', () => {
  const tracker = new CodexSelection();
  const worker = { model: 'first', effort: 'high' } as WorkerInfo;
  tracker.report(worker, { event: 'UserPromptSubmit', sessionId: 'root', turnId: 'new', model: 'second' });
  assert.equal(worker.effort, undefined);
  assert.equal(tracker.context(worker, { model: 'old', position: 100, turnId: 'old' }), false);
  assert.equal(tracker.context(worker, { model: 'second', effort: 'xhigh', position: 110, turnId: 'new' }), true);
  assert.equal(worker.effort, 'xhigh');
  tracker.report(worker, { event: 'Stop', sessionId: 'root', turnId: 'new', model: 'third', effort: 'minimal' });
  assert.equal(tracker.context(worker, { model: 'second', position: 110, turnId: 'new' }), false);
  assert.deepEqual([worker.model, worker.effort], ['third', 'minimal']);
  assert.equal(tracker.context(worker, { model: 'fourth', effort: 'low', position: 120 }), true);
  assert.deepEqual([worker.model, worker.effort], ['fourth', 'low']);
});

test('an atomic /model settings change updates the idle worker without waiting for a turn', { timeout: 5000 }, async (t) => {
  const home = profile(t);
  const tracker = new CodexSelection();
  const worker = { model: 'before', effort: 'high' } as WorkerInfo;
  const update = new Promise<void>((resolve) => tracker.watch(home, worker, resolve));
  try {
    const tmp = path.join(home, 'staging');
    writeFileSync(tmp, 'model = "after"\nmodel_reasoning_effort = "low"\n[profiles.other]\nmodel = "wrong"\n');
    renameSync(tmp, path.join(home, 'config.toml'));
    const timeout = setTimeout(() => {}, 5000);
    try { await update; } finally { clearTimeout(timeout); }
    assert.deepEqual([worker.model, worker.effort], ['after', 'low']);
  } finally {
    tracker.close();
  }
});
