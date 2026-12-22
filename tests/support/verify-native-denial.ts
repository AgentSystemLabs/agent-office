/**
 * Opt-in test of the native request/decline lifecycle. A new, read-only thread in a new project.
 * No application secrets are used by this test. Never approve a request. Never open a user session.
 */
import { mkdirSync,existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { officeBrowser } from './office-browser.js';
import { randomBytes } from 'node:crypto';

const provider=process.argv[2], root=process.argv[3];
if (process.env.AGENT_OFFICE_LIVE_TEST!=='1'|| !['codex-plus','codex-fly'].includes(provider) || !root || !path.isAbsolute(root)) throw new Error('請指定供應商和全新的專案資料夾，並明確啟用實測。');
mkdirSync(root);
const data=path.join(root,'Demo'),projects=path.join(root,'Projects');
for(const dir of [data,projects])mkdirSync(dir);
for(const key of Object.keys(process.env)) if (/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(key))delete process.env[key];
Object.assign(process.env,{AGENT_OFFICE_LOCAL_ONLY:'1', AGENT_OFFICE_CODEX_NATIVE:'1',AGENT_OFFICE_DATA_ROOT:data,AGENT_OFFICE_WORK_ROOT:projects});
const {loadConfig}=await import('../../src/server/config.js');
const {startServer}=await import('../../src/server/server.js');
const password=randomBytes(19).toString('hex');
const cfg=loadConfig([data,'--password',password,'--agent','codex','--no-open','--projects',projects]);
cfg.port=0;
const openOffice=()=>startServer(cfg,{publicDir:path.resolve('dist/public')});
let office=await openOffice();
const browser=await officeBrowser().catch(e=>{office.shutdown();throw e});
const address=()=>{
  const addr=office.server.address();
  assert.ok(addr && typeof addr!=='string');
  return 'http://127.0.0.1:'+addr.port;
};
let base=address();
const page=await browser.newPage({viewport:{width:1400,height:960},locale:'zh-TW'});
const errors:string[]=[];
page.on('pageerror',e=>errors.push(e.name));
page.setDefaultTimeout(12000);
let phase='登入';
let refused=0;
let manager=office.floors()[0].workers;
const wait=async(fn:()=>boolean,timeout=60000)=>{
  for(let t=Date.now()+timeout;Date.now()<t;){ if(fn())return;await delay(120); }
  throw new Error('timeout');
};
await page.route('**/*',route=>{
  const request=route.request(), url=new URL(request.url());
  if(url.origin!==base)return route.abort();
  if (url.pathname==='/api/codex-office' && request.method()==='POST'){
    const body=request.postDataJSON();
    if(body.action==='review'){
      if(body.decision!=='decline')return route.abort();
      refused++;
    }
  }
  return route.continue();
});
const login=async()=>{
  await page.goto(base+'/login?next=/lite');
  if(page.url().includes('/login')){
    await page.fill('#password',password);
    await page.click('#submit');
    await page.waitForURL('**/lite');
  }
  await page.waitForSelector('form.lite-name input, #floor option[value]:not([value=""])',{state:'attached'});
  if(await page.locator('form.lite-name input').count()){
    await page.fill('form.lite-name input','驗收');
    await page.click('form.lite-name button[type=submit]');
  }
  await page.waitForSelector('#floor option[value]:not([value=""])',{state:'attached'});
};
try {
  await login();
  phase='雇用唯讀測試員工';
  await page.click('#btn-new');
  const id='#ask-provider';
  await page.selectOption(id,provider);
  await page.waitForSelector(id+'-permission:enabled option[value=read-only]',{state:'attached'});
  await page.waitForSelector(id+'-model option:nth-child(2)',{state:'attached'});
  await page.selectOption(id+'-model',{index:1});
  await page.selectOption(id+'-effort','low');
  await page.selectOption(id+'-permission','read-only');
  const prompt='這是原生核准視窗的拒絕流程測試。請使用一次原生 request_permissions 工具，僅申請目前空白工作目錄的檔案寫入權限。若沒有此工具，就用原生需要人工審核的單次命令請求執行 Write-Output OFFICE_REVIEW_DEMO。不要真的建立或修改檔案、不要讀取檔案、不要要求永久授權、不要連網或委派，遭拒絕後不得重試或改用其他方式，直接回覆 DECLINED。';
  await page.fill('form.ask textarea',prompt);
  await page.click('form.ask footer button[type=submit]');
  await wait(()=>!!manager.list()[0]);
  let worker=manager.list()[0];
  const followUp='測試結束。請勿呼叫工具或委派，只回答 OFFICE_DONE';
  phase='加入待送出的指示';
  await wait(()=>['working','needs_input','failed','done'].includes(worker.status));
  assert.equal(worker.status,'working');
  assert.equal(manager.prompt(worker.id,followUp,'驗收'),undefined);
  assert.equal(worker.native?.queued,1);
  phase='等待原生要求';
  await wait(()=>['needs_input','done','failed','cancelled'].includes(worker.status));
  console.log(provider,'原生狀態',worker.status,worker.native?.problem ?? 'ok','要求數',worker.native?.pending ?? 0);
  assert.equal(worker.native?.effective?.sandbox,'readOnly');
  assert.equal(worker.status,'needs_input');
  assert.equal(worker.native?.pending,1);
  assert.ok(worker.waitingSince);
  phase='實際拒絕';
  const desk=manager.nativeDesk(worker.id)!;
  const request=desk.reviews.list()[0];
  assert.ok(['permissions','command'].includes(request.kind) && request.original.length);
  await page.locator('.lite-card').click();
  await page.locator('.native-tools').getByRole('button',{name:'查看要求'}).click();
  const review=page.locator('.native-review');
  await review.locator('pre').first().waitFor();
  assert.ok((await review.innerText()).includes('原生要求原文'));
  assert.equal(await review.locator('pre').first().textContent(),request.original);
  const decisions=JSON.parse(request.original).params.availableDecisions;
  const cancelOnly=Array.isArray(decisions) && !decisions.includes('decline') && decisions.includes('cancel');
  console.log('原生拒絕選項',cancelOnly?'拒絕並取消':'拒絕');
  assert.equal(!!request.declineEndsTurn,cancelOnly);
  await review.getByRole('button',{name:cancelOnly?'拒絕並取消本回合':'拒絕',exact:true}).click();
  await review.waitFor({state:'detached'});
  await wait(()=>['done','failed','cancelled'].includes(worker.status) && (!worker.native?.queued || !!worker.native.paused));
  await delay(350);
  console.log(provider,'實際要求類型',request.kind,'已拒絕',refused,'次，結束狀態',worker.status,'未決數',worker.native?.pending);
  assert.equal(refused,1);
  assert.equal(worker.native?.pending,0);
  assert.equal(worker.waitingSince,undefined);
  assert.equal(worker.acked,true);
  assert.equal(desk.reviews.size,0);
  assert.equal(worker.native?.effective?.sandbox,'readOnly');
  if (cancelOnly) {
    assert.equal(worker.status,'cancelled');
    await page.locator('.native-tools').getByRole('button',{name:'查看要求'}).waitFor({state:'hidden'});
    assert.equal(await page.locator('.native-review').count(),0);
    phase='重啟後核對未送出的指示';
    const n=worker.native?.lastTurn;
    const thread=worker.sessionId,employee=worker.id;
    assert.equal(worker.native?.paused,true);
    assert.equal(worker.native?.queued,1);
    assert.equal(worker.prompt,prompt);
    await page.goto('about:blank');
    office.shutdown();
    await delay(1800);
    office=await openOffice();
    manager=office.floors()[0].workers;
    base=address();
    await login();
    await wait(()=>manager.list().length===1 && !['starting','offline'].includes(manager.list()[0].status));
    worker=manager.list()[0];
    await delay(750);
    assert.equal(worker.id,employee);
    assert.equal(worker.sessionId,thread);
    assert.equal(worker.native?.lastTurn,n);
    assert.equal(worker.status,'cancelled');
    assert.equal(worker.prompt,prompt);
    assert.equal(worker.native?.paused,true);
    assert.equal(worker.native?.queued,1);
    assert.equal(worker.native?.pending,0);
    await page.locator('.lite-card').click();
    const option=(name:string)=>page.locator('.native-tools').getByRole('button',{name,exact:true});
    await option('核對未送出指示').click();
    await page.locator('.native-paused pre').waitFor();
    assert.equal(await page.locator('.native-paused pre').textContent(),followUp);
    await page.keyboard.press('Escape');
    assert.equal(worker.native?.lastTurn,n);
    assert.equal(worker.native?.effective?.sandbox,'readOnly');
    phase='手動接續待送出工作';
    await option('接續未完成工作').click();
    await wait(()=>worker.native?.lastTurn!==n);
    await wait(()=>worker.status==='done' || worker.status==='failed' || worker.status==='needs_input');
  }
  assert.equal(worker.status,'done');
  assert.equal(worker.native?.queued,0);
  assert.equal(worker.prompt,followUp);
  assert.equal(worker.native?.confirmed,true);
  const rpc=await import('../../src/server/native/rpc.js');
  assert.ok(provider==='codex-plus'||provider==='codex-fly');
  const turns=await rpc.withNative(provider,async r=>r.request('thread/turns/list',{threadId:worker.sessionId,itemsView:'notLoaded',limit:5,deferImages:true}));
  assert.equal(turns.data.length,2);
  assert.equal(new Set(turns.data.map((t:{id:string})=>t.id)).size,2);
  if(cancelOnly)console.log('通過：取消時暫停、整站重啟保留、畫面核對原文、手動接續後為兩個相異回合。');
  assert.equal(worker.waitingSince,undefined);
  assert.equal(worker.native?.pending,0);
  assert.equal(refused,1);
  assert.equal(existsSync(path.join(worker.native!.cwd!,'OFFICE_REVIEW_DEMO')),false);
  await page.click('.term button.close');
  await page.waitForSelector('li.lite-worker.done');
  assert.equal(await page.locator('.lite-worker.waiting').count(),0);
  assert.deepEqual(errors,[]);
  console.log('通過：原生請求、中文核對、拒絕、回合完成與紅色提示解除。未核准任何要求。');
} catch (e) {
  console.error('未通過',phase,(e as Error).name,(e as Error).stack?.match(/verify-native-denial.ts:\d+:\d+/)?.[0]);
  process.exitCode=1;
} finally {
  const w=manager.list()[0];
  if (w && ['needs_input','working'].includes(w.status)) await manager.nativeDesk(w.id)?.command({action:'cancel',worker:w.id}).catch(()=>{});
  await browser.close();
  office.shutdown();
}
