/** A single new read-only turn. Verify the local queue across restarts and migrate a synthetic
 * pre-native record for this new session only. Never open or modify any personal employee.
 * AGENT_OFFICE_LIVE_TEST=1 node --import tsx tests/support/verify-native-queue.ts <new folder> */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { withNative } from '../../src/server/native/rpc.js';
import { officeBrowser } from './office-browser.js';

const root = process.argv[2];
if (process.env.AGENT_OFFICE_LIVE_TEST !== '1' || !root || !path.isAbsolute(root)) throw new Error('僅可在全新資料夾明確啟用原生驗收。');
mkdirSync(root);
const data = path.join(root, 'Demo');
const projects = path.join(root, 'Projects');
mkdirSync(data);
mkdirSync(projects);
for (const k of Object.keys(process.env)) if (/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(k)) delete process.env[k];
Object.assign(process.env, { AGENT_OFFICE_LOCAL_ONLY: '1', AGENT_OFFICE_CODEX_NATIVE: '1', AGENT_OFFICE_DATA_ROOT: data, AGENT_OFFICE_WORK_ROOT: projects });
const { loadConfig } = await import('../../src/server/config.js');
const { startServer } = await import('../../src/server/server.js');
const cfg = loadConfig([data, '--password', 'local-test-only', '--agent', 'codex', '--no-open', '--projects', projects]);
cfg.port = 0;
const openOffice = () => startServer(cfg, {publicDir: path.resolve('dist/public')});
let office = await openOffice();
const address = () => {
  const addr = office.server.address();
  assert.ok(addr && typeof addr !== 'string');
  return 'http://127.0.0.1:' + addr.port;
};
let base = address();
const browser = await officeBrowser().catch(e => { office.shutdown(); throw e; });
const page = await browser.newPage({ viewport: {width: 1420, height: 945}, locale: 'zh-TW' });
let phase = '登入';
const errors: string[] = [];
page.on('pageerror', e => errors.push(e.name));
page.setDefaultTimeout(16000);
await page.route('**/*', route => route.request().url().startsWith(base + '/') ? route.continue() : route.abort());
const waitFor = async (fn: () => unknown, ms = 30000) => {
  for (const until = Date.now() + ms; Date.now() < until; ) { if (fn()) return; await delay(100); }
  throw new Error('未達預期狀態');
};
const workers = () => office.floors()[0].workers.list();
const login = async () => {
  await page.goto(base + '/login?next=/lite');
  if (page.url().includes('/login')) {
    await page.fill('#password', 'local-test-only');
    await page.click('#submit');
    await page.waitForURL('**/lite');
  }
  await page.waitForSelector('form.lite-name input, #floor option[value]:not([value=""])', { state:'attached' });
  if (await page.locator('form.lite-name input').count()) {
    await page.fill('form.lite-name input', 'Save');
    await page.click('form.lite-name button[type=submit]');
  }
  await page.waitForSelector('#floor option[value]:not([value=""])', { state: 'attached' });
  assert.equal(await page.getAttribute('html', 'lang'), 'zh-TW');
};

const task = () => office.floors()[0].queue.state().tasks[0];
const restart = async (migrate?: () => void) => {
  await page.goto('about:blank');
  office.shutdown();
  await delay(1700);
  migrate?.();
  office = await openOffice();
  base = address();
  await login();
};
try {
  await login();
  phase='暫停佇列';
  await page.click('#btn-queue');
  await page.waitForSelector('#queue-provider-permission:enabled');
  for(let n=2;n>=0;n--){
    await page.click('.queue-limit button:first-child');
    await waitFor(()=>office.floors()[0].queue.limit===n);
  }
  await page.selectOption('#queue-provider','codex-fly');
  await page.locator('#queue-provider-permission:enabled option[value="read-only"]').waitFor({state:'attached'});
  await page.locator('#queue-provider-model option:nth-child(3)').waitFor({state:'attached'});
  await page.selectOption('#queue-provider-model',{index:1});
  const model=await page.inputValue('#queue-provider-model');
  await page.selectOption('#queue-provider-effort','low');
  await page.selectOption('#queue-provider-permission','read-only');
  const prompt='  佇列接續驗收。請勿使用工具、讀寫檔案、執行命令或委派。只回答 QUEUE_OK  ';
  await page.fill('form.queue-add textarea',prompt);
  await page.click('form.queue-add button[type=submit]');
  await page.waitForSelector('.queue-list li.queued');
  assert.equal(await page.inputValue('form.queue-add textarea'),'');
  const id=task().id;
  assert.equal(task().prompt,prompt);
  assert.equal(task().status,'queued');
  assert.equal(task().permission,'read-only');
  assert.equal(workers().length,0);
  phase='重啟保留暫停及原始指示';
  await restart();
  assert.equal(office.floors()[0].queue.limit,0);
  assert.equal(task().id,id);
  assert.equal(task().status,'queued');
  assert.equal(task().prompt,prompt);
  assert.equal(task().provider,'codex-fly');
  assert.equal(task().model,model);
  assert.equal(task().effort,'low');
  assert.equal(task().permission,'read-only');
  assert.equal(workers().length,0);
  await page.click('#btn-queue');
  await page.waitForSelector('.queue-list li.queued');
  await page.click('.queue-limit button:last-child');
  phase='唯讀真實派工完成通知';
  await waitFor(()=>task().status==='done',95000);
  assert.equal(workers().length,1);
  const w=workers()[0];
  const sid=w.sessionId, turn=w.native?.lastTurn;
  assert.ok(sid && turn && w.native?.cwd===path.join(projects,w.id));
  assert.equal(task().workerId,w.id);
  assert.equal(task().outcome,'done');
  assert.equal(w.native?.effective?.sandbox,'readOnly');
  assert.equal(w.native?.confirmed,true);
  assert.equal(w.native?.pending,0);
  assert.equal(w.native?.queued,0);
  assert.equal(w.status,'done');
  assert.equal(w.prompt,prompt);
  const snap=office.floors()[0].workers.attach(w.id,'receipt','驗收');
  assert.ok(snap?.data.includes('QUEUE_OK'));
  office.floors()[0].workers.detach(w.id,'receipt');
  await page.waitForSelector('.queue-list li.done');
  const text=await page.innerText('.queue-list li.done');
  assert.ok(text.includes('已完成') && text.includes('唯讀') && text.includes(model));
  assert.ok(!text.includes('未找到 PR'));
  assert.ok((await page.innerText('.queue .note')).includes('不會建立 Git 工作樹'));
  assert.equal(await page.locator('li.lite-worker.waiting').count(),0);
  console.log('暫停及重啟後從瀏覽器放行，唯讀執行、完成通知、工作目錄、員工及任務對應通過。');
  phase='整站再次重啟不重複派工';
  await restart();
  await waitFor(()=>workers().length===1 && workers()[0].status==='done');
  assert.equal(office.floors()[0].queue.limit,1);
  assert.equal(task().id,id);
  assert.equal(task().outcome,'done');
  assert.equal(task().workerId,w.id);
  assert.equal(workers()[0].native?.lastTurn,turn);
  assert.equal(workers()[0].sessionId,sid);
  assert.equal(workers()[0].native?.effective?.sandbox,'readOnly');
  phase='舊員工格式接續';
  const file=path.join(data,'.agent-office','workers.json');
  // Only this newly-created test directory. Simulate an older employee saved before the
  // native integration existed. No hooks are installed, enabled or trusted.
  await restart(()=>{
    const old=[{ id:w.id, name:'Save', deskId:w.deskId, provider:'codex-fly', sessionId:sid,
      task:w.task, prompt, model, effort:'low', midTurn:false }];
    writeFileSync(file,JSON.stringify(old));
  });
  await waitFor(()=>workers().length===1 && ['done','failed'].includes(workers()[0].status));
  const migrated=workers()[0];
  assert.equal(migrated.status,'done');
  assert.equal(migrated.native?.lastTurn,turn);
  assert.equal(migrated.sessionId,sid);
  assert.equal(migrated.native?.cwd,w.native?.cwd);
  assert.equal(migrated.native?.pending,0);
  assert.equal(migrated.native?.queued,0);
  assert.equal(migrated.model,model);
  assert.equal(migrated.effort,'low');
  assert.deepEqual(migrated.task,w.task);
  assert.equal(migrated.prompt,prompt);
  assert.ok(!readFileSync(file,'utf8').includes('hookToken'));
  await page.waitForSelector('li.lite-worker.done');
  assert.equal(await page.locator('li.lite-worker.waiting').count(),0);
  await withNative('codex-fly',async rpc=>{
    const turns=await rpc.request('thread/turns/list',{threadId:sid,itemsView:'notLoaded',limit:3});
    assert.equal(turns.data.length,1);
    assert.equal(turns.data[0].id,turn);
  });
  assert.deepEqual(errors,[]);
  console.log('多次重啟與舊版員工遷移後仍只有一回合，無重送、無卡住等待、無新增 Hooks。');
} catch(e) {
  console.error('驗收未通過',phase,(e as Error).name,(e as Error).stack?.match(/verify-native-queue.ts:\d+:\d+/)?.[0],errors);
  console.error('員工狀態',workers().map(w=>[w.status,w.native?.phase,w.native?.problem].join(' ')));
  process.exitCode=1;
} finally {
  await browser.close();
  office.shutdown();
}
