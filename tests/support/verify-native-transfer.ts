/** Opt-in cross-process handoff. The native client can only receive the fresh ID created below.
 * No CLI trust acceptance, no access to personal conversations or files, no approval. */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { isCodexEnvironment } from '../../src/shared/providers.js';
import { WorkerManager, type WorkerEvents } from '../../src/server/workers.js';
import { Ledger } from '../../src/server/usage.js';
import { claim, history, inspectSession, loaded } from '../../src/server/native/history.js';
import { nativeId, proxyEnv, withNative, OfficeError } from '../../src/server/native/rpc.js';
import { nativeModels, supportedModes } from '../../src/server/native/catalogue.js';
import { effective, requirePolicy } from '../../src/server/native/permissions.js';
import { isThreadId } from '../../src/shared/codex-office.js';

if (process.argv[2] === '--probe') {
  const id = process.argv[3];
  if (!isThreadId(id)) process.exit(3);
  try { (await claim(id))(); process.exit(0); }
  catch (e) { process.exit(e instanceof OfficeError && e.code === 'occupied' ? 2 : 3); }
}
const provider=process.argv[2], dir=process.argv[3];
if (process.env.AGENT_OFFICE_LIVE_TEST!=='1' || !isCodexEnvironment(provider) || !dir || !path.isAbsolute(dir))
  throw new Error('請指定供應商及新的隔離測試資料夾。');
for(const key of Object.keys(process.env)) if (/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(key))delete process.env[key];
Object.assign(process.env,{AGENT_OFFICE_LOCAL_ONLY:'1',AGENT_OFFICE_CODEX_NATIVE:'1'});
const data=path.join(dir,'.agent-office'), work=path.join(dir,'work');
mkdirSync(dir);
mkdirSync(data);
mkdirSync(work);
const probe = (id:string) => new Promise<number|null>((resolve,reject)=>{
  const child=spawn(process.execPath,['--import','tsx',import.meta.filename,'--probe',id],
    { env:proxyEnv(provider), windowsHide:true, stdio:'ignore', timeout:12000 });
  child.once('error',reject);
  child.once('exit',resolve);
});
const wait=async(ok:()=>boolean|Promise<boolean>,ms=25000)=>{
  for(let deadline=Date.now()+ms;Date.now()<deadline;){ if(await ok())return; await delay(200); }
  throw new Error('timeout');
};
const events:WorkerEvents={update(){},remove(){},screen(){},data(){},toast(){}};
const manager=new WorkerManager(work,data,process.execPath,[],{url:'http://127.0.0.1:1',token:''},events,
  new Ledger(data,{pauseHiring:false},()=>{},()=>{}));
let phase='新會話';
try {
  const model=await withNative(provider,async rpc=>(await nativeModels(rpc,provider)).find(x=>x.efforts?.includes('low')));
  assert.ok(model);
  const employee=manager.spawn('desk-1','驗收','這是本機會話交還測試，請勿開啟任何檔案、呼叫工具、委派或執行命令。請只回答 HANDOFF_OK。',
    false,'agent',provider,model.id,'low',undefined,undefined,[],undefined,{permission:'read-only'});
  assert.ok(typeof employee==='object');
  await wait(()=>['done','failed','cancelled','needs_input'].includes(employee.status),90000);
  assert.equal(employee.status,'done');
  const threadId=employee.sessionId,turnId=employee.native?.lastTurn;
  assert.ok(isThreadId(threadId)&&isThreadId(turnId)&&employee.native?.confirmed);
  phase='不同程序與供應商的占用隔離';
  assert.equal(await probe(threadId),2);
  const other=provider==='codex-plus'?'codex-fly':'codex-plus';
  await withNative(other,async rpc=>await assert.rejects(inspectSession(rpc,other,threadId),/missing/));
  console.log(provider,'跨程序保留及跨供應商隔離通過。');
  phase='交還至原生用戶端';
  await manager.nativeDesk(employee.id)!.command({worker:employee.id,action:'release'});
  assert.equal(await probe(threadId),0);
  assert.equal(manager.resume(employee.id),'Reconnect the worker first');
  assert.equal(employee.native?.phase,'released');
  const reconnect = () => manager.resume(employee.id,undefined,{action:'connect',worker:employee.id});
  await withNative(provider, async external=>{
    await wait(async()=>!(await loaded(external)).has(threadId));
    const row=await inspectSession(external,provider,threadId);
    assert.equal(path.relative(row.cwd,work),'');
    const result=await external.request('thread/resume',{threadId,excludeTurns:true,modelProvider:nativeId(provider),cwd:work,
      permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user',config:{thread_unload_delay_secs:0}});
    assert.equal(result.thread?.id,threadId);
    try {
      requirePolicy(effective(result),'read-only',false);
      assert.equal(result.thread.status.type,'idle');
      phase='外部用戶端占用中';
      const seen=await withNative(provider,async rpc=>(await history(rpc,provider)).items.find(x=>x.id===threadId));
      assert.ok(seen?.occupied);
      assert.equal(reconnect(),undefined);
      await wait(()=>employee.native?.phase==='unavailable'||employee.native?.phase==='connected');
      assert.equal(employee.native?.problem,'occupied');
      assert.equal(manager.nativeDesk(employee.id),undefined);
      assert.ok(manager.prompt(employee.id,'must never reach Codex'));
      const active=await external.request('thread/read',{threadId,includeTurns:false});
      assert.equal(active.thread.status.type,'idle');
      assert.equal(active.thread.canAcceptDirectInput,true);
      const turns=await external.request('thread/turns/list',{threadId,limit:3,itemsView:'notLoaded'});
      assert.equal(turns.data.length,1);
      assert.equal(turns.data[0].id,turnId);
      console.log(provider,'獨立原生用戶端接手後，辦公室標示占用、停止重連及送出。未更動原回合。');
    } finally {
      await external.request('thread/unsubscribe',{threadId});
    }
    await wait(async()=>!(await loaded(external)).has(threadId));
  });
  if(process.argv.includes('--cli')){
    const sticky = process.argv.includes('--sticky');
    // Optional: reproduce the 0.179 TUI retaining an earlier auto reviewer even
    // when the CLI received both --sandbox read-only and --ask-for-approval on-request.
    const verifyReviewer = async (before:boolean) => withNative(provider,async rpc=>{
      await inspectSession(rpc,provider,threadId);
      if(before)assert.ok((await supportedModes(rpc,provider)).modes.includes('auto-review'));
      const reply=await rpc.request('thread/resume',{threadId,excludeTurns:true,modelProvider:nativeId(provider),
        cwd:work,runtimeWorkspaceRoots:[work],config:{thread_unload_delay_secs:0},
        ...(before&&{permissions:':workspace',approvalPolicy:'on-request',approvalsReviewer:'auto_review'})});
      assert.equal(reply.thread.id,threadId);
      try{
        assert.equal(reply.thread.status.type,'idle');
        requirePolicy(effective(reply),before?'auto-review':'read-only',false);
        const turns=await rpc.request('thread/turns/list',{threadId,limit:3,itemsView:'notLoaded'});
        assert.equal(turns.data.length,1);
        assert.equal(turns.data[0].id,turnId);
      }finally{
        await rpc.request('thread/unsubscribe',{threadId});
      }
      await wait(async()=>!(await loaded(rpc)).has(threadId));
    });
    if(sticky)await verifyReviewer(true);
    phase='原生終端機接續';
    const {verifyTerminal}=await import('./verify-native-terminal.js');
    await verifyTerminal(provider,threadId,work,turnId,probe,process.argv.includes('--en'));
    if(sticky){
      phase='終端機退出後的審核器';
      await verifyReviewer(false);
      console.log(provider,'先前的自動審核已切回由您審核、唯讀、按需求審核，沒有新回合。');
    }
  }
  phase='釋放後取回';
  assert.equal(reconnect(),undefined);
  await wait(()=>employee.native?.phase==='connected'||employee.native?.phase==='unavailable');
  assert.equal(employee.native?.phase,'connected');
  assert.equal(employee.status,'done');
  assert.equal(employee.native?.pending,0);
  assert.equal(employee.sessionId,threadId);
  assert.equal(employee.native?.lastTurn,turnId);
  assert.equal(employee.native?.effective?.sandbox,'readOnly');
  assert.equal(await probe(threadId),2);
  await manager.nativeDesk(employee.id)!.command({worker:employee.id,action:'release'});
  console.log(provider,'交還後重新連接通過。員工、會話及最後一個回合保持相同。');
} catch(e) {
  console.error('未通過',phase,(e as Error).name,(e as Error).stack?.match(/verify-native-(?:transfer|terminal).ts:\d+:\d+/)?.[0],e instanceof OfficeError?e.code:'');
  process.exitCode=1;
} finally {
  manager.shutdown();
}
