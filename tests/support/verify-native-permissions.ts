/** Explicitly opt in to a real permissions check, optionally one billable workspace write
 * inside a new empty test desk. No personal session, full access or approval is ever granted.
 * AGENT_OFFICE_LIVE_TEST=1 node --import tsx tests/support/verify-native-permissions.ts codex-fly <new root> [--write] */
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { WorkerManager, type WorkerEvents } from '../../src/server/workers.js';
import { Ledger } from '../../src/server/usage.js';
import { withNative } from '../../src/server/native/rpc.js';
import { nativeModels, supportedModes } from '../../src/server/native/catalogue.js';
import { loaded } from '../../src/server/native/history.js';
import { samePolicy } from '../../src/server/native/permissions.js';
import type { EffectivePermission } from '../../src/shared/codex-office.js';

const provider=process.argv[2], root=process.argv[3];
if(process.env.AGENT_OFFICE_LIVE_TEST!=='1'||(provider!=='codex-fly'&&provider!=='codex-plus')||!path.isAbsolute(root))
  throw new Error('需要指定供應商、全新的絕對路徑並明確啟用原生測試。');
for(const name of Object.keys(process.env)) if(/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(name)) delete process.env[name];
const data=path.join(root,'Data'), dir=path.join(data,'.agent-office'), projects=path.join(root,'Projects');
for(const d of [root,data,dir,projects]) mkdirSync(d);
Object.assign(process.env,{ AGENT_OFFICE_LOCAL_ONLY:'1', AGENT_OFFICE_CODEX_NATIVE:'1',AGENT_OFFICE_DATA_ROOT:data,AGENT_OFFICE_WORK_ROOT:projects });
const events:WorkerEvents={update(){},remove(){},screen(){},data(){},toast(){}};
const manager=new WorkerManager(data,dir,process.execPath,[],{url:'http://127.0.0.1:1',token:''},events,
  new Ledger(dir,{pauseHiring:false},()=>{},()=>{}));
const wait = async (f:()=>boolean, ms=20000) => {
  for(let end=Date.now()+ms;Date.now()<end;){ if(f())return; await delay(100); }
  throw new Error('未達預期狀態');
};
let stage='查詢原生權限';
try {
  const {modes,model}=await withNative(provider,async rpc=>({
    modes:(await supportedModes(rpc,provider)).modes,
    model:(await nativeModels(rpc,provider)).find(m=>m.efforts?.includes('low'))?.id,
  }));
  assert.ok(model && modes.includes('read-only') && modes.includes('workspace'));
  const w=manager.spawn('desk-1','驗收',undefined,false,'agent',provider,model,'low',undefined,undefined,[],undefined,{permission:'read-only'});
  assert.ok(typeof w==='object');
  await wait(()=>w.status==='idle'||w.status==='failed');
  const worker=w.id;
  const d=manager.nativeDesk(worker);
  assert.ok(d && w.native && w.native.effective?.sandbox==='readOnly');
  assert.equal(w.native.cwd,path.join(projects,w.id));
  const current=()=>manager.get(worker)!.native!;
  let expected: EffectivePermission | undefined;
  stage='拒絕未確認的完整存取';
  await assert.rejects(d.command({worker,action:'settings',permission:'full'}),/permission/);
  assert.equal(current().effective?.sandbox,'readOnly');
  for (const permission of ['workspace','auto-review','inherit','read-only','workspace'] as const) {
    if(!modes.includes(permission))continue;
    stage=permission;
    await d.command({worker,action:'settings',permission,model,effort:'low'});
    const n=current(), policy=n.effective;
    assert.equal(n.permission,permission);
    assert.ok(policy && n.phase==='connected' && n.draft && !n.pending && !n.changing && !n.lastTurn);
    assert.ok(policy.sandbox!=='dangerFullAccess' && policy.sandbox!=='externalSandbox');
    assert.equal(n.cwd,path.join(projects,w.id));
    if (permission==='inherit') expected=policy;
    else {
      assert.equal(policy.sandbox,permission==='read-only'?'readOnly':'workspaceWrite');
      assert.equal(policy.approval,'on-request');
      assert.equal(policy.reviewer,permission==='auto-review'?'auto_review':'user');
      assert.equal(policy.network,false);
      assert.equal(policy.writableRoots?.length??0,0);
    }
    console.log(provider,permission,policy.sandbox,policy.approval,policy.reviewer,'額外可寫目錄',policy.writableRoots?.length??0);
  }
  if(process.argv.includes('--write')){
    stage='工作區自主寫入';
    const folder=path.join(projects,w.id);
    assert.deepEqual(readdirSync(folder),[]);
    const prompt='工作區權限驗收。請只用一次內建 apply_patch 在目前空白工作目錄新增 OFFICE_WORKSPACE_OK.txt，唯一一行內容為 WORKSPACE_OK。不要使用命令列、讀取或修改其他檔案、連網、要求額外權限或委派。若不能執行請直接停止，不要重試。成功後只回答 WRITTEN。';
    assert.equal(manager.prompt(worker,prompt,'驗收'),undefined);
    await wait(()=>['done','failed','needs_input','cancelled'].includes(w.status),90000);
    console.log(provider,'實際寫入回合',w.status,current().problem??'ok','未決',current().pending);
    if(w.status==='needs_input') await d.command({worker,action:'cancel'});
    assert.ok(w.status==='done' && current().confirmed && !current().pending);
    assert.deepEqual(readdirSync(folder),['OFFICE_WORKSPACE_OK.txt']);
    assert.equal(readFileSync(path.join(folder,'OFFICE_WORKSPACE_OK.txt'),'utf8').trim(),'WORKSPACE_OK');
    assert.equal(current().effective?.sandbox,'workspaceWrite');
    await d.command({worker,action:'settings',permission:'read-only',model,effort:'low'});
    assert.equal(current().effective?.sandbox,'readOnly');
    console.log('專屬空白測試目錄寫入一個指定檔案後切回唯讀，未請求或核准任何額外權限。');
  }
  await d.command({worker,action:'release'});
  assert.equal(w.native?.phase,'released');
  if(process.argv.includes('--write')){
    stage='工作區會話交還後重新沿用此目錄的原生設定';
    const thread=w.sessionId, last=current().lastTurn;
    assert.ok(thread && last && expected);
    for (const permission of ['workspace','inherit','read-only'] as const) {
      await withNative(provider,async rpc=>{
        for(let i=0;i<40&&(await loaded(rpc)).has(thread);i++)await delay(250);
        assert.ok(!(await loaded(rpc)).has(thread));
      });
      assert.equal(manager.resume(worker,undefined,{action:'connect',worker,permission,model,effort:'low'}),undefined);
      await wait(()=>current().phase==='connected'||current().phase==='unavailable');
      const n=current();
      assert.ok(n.phase==='connected' && n.effective && n.permission===permission);
      assert.equal(w.sessionId,thread);
      assert.equal(n.lastTurn,last);
      assert.equal(w.status,'done');
      if(permission==='inherit')assert.ok(samePolicy(n.effective,expected));
      else assert.equal(n.effective.sandbox,permission==='workspace'?'workspaceWrite':'readOnly');
      await manager.nativeDesk(worker)!.command({worker,action:'release'});
    }
    const page=await withNative(provider,rpc=>rpc.request('thread/turns/list',{threadId:thread,itemsView:'notLoaded',limit:3}));
    assert.equal(page.data.length,1);
    assert.equal(page.data[0].id,last);
    console.log('切回原生預設後，沿用目錄的實際政策，未默認保留上次的工作區寫入權限。原回合維持一筆。');
  }
} catch(error) {
  const n=manager.list()[0]?.native;
  console.error('未通過',stage,(error as Error).name,(error as Error).stack?.match(/verify-native-permissions.ts:\d+:\d+/)?.[0],n?.phase,n?.problem);
  process.exitCode=1;
} finally { manager.shutdown(); }
