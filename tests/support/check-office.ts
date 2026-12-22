/** Run with node --import tsx tests/support/check-office.ts after building.
 * Real loopback server, PTYs, hook bridge, browser. Only the provider executable is a fixture. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { officeBrowser } from './office-browser.js';
import { fixtureCommand, removeFixtureAfterSuite } from './fixture-command.js';
import { test } from 'node:test';

const fixture = `
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');
const id = process.env.AGENT_OFFICE_WORKER_ID;
const hook = join(process.cwd(), '.agent-office', 'agent-office-codex-hook.cjs');
const model = process.argv[process.argv.indexOf('--model') + 1];
const notify = event => execFileSync(process.execPath, [hook, event], {
  input: JSON.stringify({session_id:id, model, turn_id:'turn-'+id, tool_name:'Bash', tool_use_id:'tool', prompt:'Save'})
});
notify('SessionStart');
notify('UserPromptSubmit');
notify('PreToolUse');
notify('PermissionRequest');
setTimeout(() => {notify('Stop'); notify('PermissionRequest');}, 1200);
setInterval(()=>{},1000);
`;

test('本機登入、雙供應商終端機、事件、2D 與 3D 介面', { timeout: 90000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'office-visual-'));
  removeFixtureAfterSuite(root);
  const project = path.join(root, 'Demo');
  mkdirSync(project);
  for (const key of Object.keys(process.env)) {
    if (/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(key)) delete process.env[key];
  }
  const binary = fixtureCommand(path.join(root, 'codex'), fixture);
  Object.assign(process.env, {
    AGENT_OFFICE_LOCAL_ONLY: '1', AGENT_OFFICE_WORKER_HOMES: path.join(root, 'workers'),
    AGENT_OFFICE_CODEX_BINARY: binary, AGENT_OFFICE_PLUS_HOME: path.join(root, 'plus'),
    AGENT_OFFICE_FLY_HOME: path.join(root, 'fly'),
  });
  for (const label of ['plus','fly']) {
    mkdirSync(path.join(root, label));
    const list = label === 'plus'
      ? { provider: 'codex-plus', models: [{ id: 'demo-plus', efforts: ['low', 'high'] }] }
      : { data: [{ id: 'demo-fly', supported_reasoning_levels: [{effort: 'minimal'}, {effort: 'high'}] }] };
    writeFileSync(path.join(root, label, 'agent-office-models.json'), JSON.stringify(list));
  }
  const { loadConfig } = await import('../../src/server/config.js');
  const { startServer } = await import('../../src/server/server.js');
  const cfg = loadConfig([project, '--no-open', '--password', 'test-only', '--projects', path.join(root, 'projects')]);
  cfg.port = 0;
  assert.equal(cfg.host, '127.0.0.1');
  const office = await startServer(cfg, { publicDir: path.resolve('dist/public') });
  const address = office.server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const browser = await officeBrowser().catch(err => { office.shutdown(); throw err; });
  const page = await browser.newPage({ viewport: { width: 1360, height: 880 } });
  const problems: string[] = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => problems.push(e.message));
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  const shot = async (name: string) => {
    await page.screenshot({path: path.join(process.env.OFFICE_SHOTS || 'dist', 'office-' + name + '.png')});
    console.log(name, (await page.locator('body').innerText()).slice(0, 600));
  };
  const waitFor = async (fn: () => unknown, ms = 30000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (fn()) return;
      await delay(100);
    }
    throw new Error('Timed out waiting for browser state');
  };
  try {
    await page.goto(origin + '/login?next=/lite');
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-TW');
    await page.fill('#password', 'wrong');
    await page.click('#submit');
    await page.waitForSelector('#error:not(:empty)');
    await shot('login');
    await page.click('.access-language');
    assert.match(await page.innerText('#error'), /Wrong password/);
    await page.click('.access-language');
    await page.fill('#password', 'test-only');
    await page.click('#submit');
    await page.waitForURL('**/lite');
    await page.fill('form.lite-name input', 'Save');
    await page.click('form.lite-name button[type=submit]');
    await page.waitForSelector('#floor option', {state:'attached'});
    const { workers } = office.floors()[0];
    const ids = ['plus','fly'].map((label, i) => {
      const worker = workers.spawn('desk-' + (i+1), 'Save', 'Save', false, 'agent', i ? 'codex-fly' : 'codex-plus', 'demo-' + label, 'high');
      assert.ok(worker && typeof worker !== 'string');
      return worker.id;
    });
    const states = new Set<string>();
    for (let i=0; i<150; i++) {
      const current = ids.map(id => workers.get(id)?.status);
      for (const state of current) if (state) states.add(state);
      if (current.every(s => s === 'done')) break;
      await delay(100);
    }
    assert.ok(states.has('needs_input'), [...states].join(','));
    await delay(450);
    assert.deepEqual(ids.map(id => workers.get(id)?.status), ['done','done']);
    await shot('lite');
    await page.locator('#workers li button').first().click();
    await page.click('.codex-guide summary');
    await shot('hooks');
    await page.click('.modal.term button.close');
    await page.click('#btn-queue');
    await shot('queue');
    await page.keyboard.press('Escape');
    await page.click('#btn-new');
    await page.locator('.provider-summary button').first().click();
    for (const p of ['plus', 'fly']) {
      await page.locator('.provider-select').first().selectOption('codex-' + p);
      await page.waitForSelector('.provider-model option[value="demo-' + p + '"]', {state: 'attached'});
      const input = page.locator('.provider-model input[list]:visible').first();
      const effort = page.locator('.provider-model select[id$="-effort"]:visible').first();
      assert.equal(await input.inputValue(), '');
      assert.equal(await effort.inputValue(), '');
      await input.fill('demo-' + p);
      const levels = await effort.locator('option:enabled').evaluateAll(rows => rows.map(row => (row as HTMLOptionElement).value));
      assert.deepEqual(levels, ['', p === 'plus' ? 'low' : 'minimal', 'high']);
      await effort.selectOption('high');
      await input.fill('manual-unknown');
      assert.equal(await effort.inputValue(), '');
      assert.ok(await effort.isDisabled());
      await input.fill('demo-' + p);
      await effort.selectOption(p === 'plus' ? 'low' : 'minimal');
      assert.equal(await input.inputValue(), 'demo-' + p);
      await delay(250);
      await shot(p);
    }
    // The real hire form accepts a display name and job profile. Rename the same live worker
    // through the shared editor and verify the list, terminal title and job fields update.
    const customName = '陳曉彤';
    const customTitle = '品質工程師';
    const customSpecialties = '繁體中文、日文、回歸測試';
    const customResponsibilities = '核對驗收項目\n整理跨供應商回歸結果';
    await page.selectOption('#ask-provider', 'codex-plus');
    await page.waitForSelector('#ask-provider-model option[value="demo-plus"]', { state: 'attached' });
    const askModelInput = page.locator('#ask-provider-model-id:visible');
    if (await askModelInput.count()) await askModelInput.fill('demo-plus');
    else await page.locator('#ask-provider-model:visible').selectOption('demo-plus');
    await page.locator('#ask-provider-effort:visible').selectOption('low');
    await page.locator('form.ask .worker-profile').waitFor();
    await page.locator('form.ask .worker-profile summary').click();
    await page.fill('form.ask input[name=name]', customName);
    await page.fill('form.ask input[name=jobTitle]', customTitle);
    await page.fill('form.ask input[name=specialties]', customSpecialties);
    await page.fill('form.ask textarea[name=responsibilities]', customResponsibilities);
    await page.locator('form.ask textarea').first().fill('只回答 PROFILE_UI_OK');
    await page.click('form.ask footer button[type=submit]');
    await waitFor(() => workers.list().some(w => w.name === customName), 30000);
    const custom = workers.list().find(w => w.name === customName)!;
    const customId = custom.id;
    const runtime = workers.get(customId)! as unknown as { pty?: unknown };
    const originalPty = runtime.pty;
    const originalModel = custom.model;
    assert.equal(custom.jobTitle, customTitle);
    assert.equal(custom.specialties, customSpecialties);
    assert.equal(custom.responsibilities, customResponsibilities);
    await waitFor(() => custom.status !== 'starting' && !!custom.sessionId);
    const originalSession = custom.sessionId;
    await page.locator('#workers li').filter({ hasText: customName }).locator('button.edit-profile').click();
    await page.waitForSelector('form.profile-editor');
    const renamed = '佐藤 春香';
    await page.fill('form.profile-editor input[name=name]', renamed);
    await page.fill('form.profile-editor input[name=jobTitle]', '品質リード');
    await page.click('form.profile-editor footer button[type=submit]');
    await waitFor(() => custom.name === renamed && custom.jobTitle === '品質リード');
    assert.equal(custom.id, customId, 'rename keeps the stable worker object and ID');
    assert.equal(runtime.pty, originalPty, 'rename does not restart the running process');
    assert.equal(custom.model, originalModel, 'rename leaves the model unchanged');
    assert.equal(custom.sessionId, originalSession, 'rename leaves the session unchanged');
    assert.equal(custom.specialties, customSpecialties);
    assert.equal(custom.responsibilities, customResponsibilities);
    assert.ok((await page.innerText('#workers')).includes(renamed));
    await page.locator('#workers li').filter({ hasText: renamed }).locator('.lite-card').click();
    await page.waitForSelector('.modal.term');
    assert.ok((await page.innerText('.term header')).includes(renamed));
    assert.ok((await page.innerText('.term header')).includes('品質リード'));
    await page.locator('.modal.term button.close').click();
    await shot('worker-profile');
    await page.evaluate(() => localStorage.setItem('agent-office.profile', JSON.stringify({name:'Save', color:'#ff8a5b',look:{}})));
    await page.goto(origin + '/?3d=1');
    await page.waitForSelector('#loading', {state:'detached',timeout:30000});
    await delay(1500);
    await page.locator('button.dock-panel').filter({ hasText: /員工|Workers/ }).click();
    await shot('3d');
    const profileRow = page.locator('#workers li').filter({ hasText: '佐藤 春香' });
    await profileRow.waitFor({ state: 'attached' });
    const profileText = await profileRow.innerText();
    assert.ok(profileText.includes('品質リード'));
    assert.ok(profileText.includes(customSpecialties));
    assert.ok(profileText.includes(customResponsibilities.split('\n')[0]));
    assert.deepEqual(problems, []);
  } catch (e) {
    await shot('failure');
    console.log(problems);
    throw e;
  } finally {
    await browser.close();
    office.shutdown();
  }
});
