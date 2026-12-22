import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareTerminal } from '../src/server/native/transfer.js';
import { nativeFixture } from './support/native-fixture.js';

function session(t: TestContext){
  const {rpc}=nativeFixture(t);
  const last={id:randomUUID(),status:'completed'};
  rpc.last=last;
  const ready=()=>({...rpc.settings(),thread:{...rpc.thread(),canAcceptDirectInput:true,status:{type:'idle'}}});
  return {rpc,ready,last};
}
test('the terminal preflight replaces a sticky auto reviewer before the TUI, without a new message',async t=>{
  const {rpc,ready}=session(t);
  rpc.intercept=(m,p)=>{
    if(m==='thread/resume'){
      const row=ready();
      row.approvalsReviewer=p.approvalsReviewer??'auto_review';
      return row;
    }
  };
  assert.equal(await prepareTerminal(rpc,'codex-plus',rpc.id),rpc.cwd);
  assert.deepEqual(rpc.calls('thread/resume'),[{
    threadId:rpc.id,excludeTurns:true,modelProvider:'openai',cwd:rpc.cwd,runtimeWorkspaceRoots:[rpc.cwd],
    permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user',config:{thread_unload_delay_secs:0}
  }]);
  assert.deepEqual(rpc.calls('thread/unsubscribe'),[{threadId:rpc.id}]);
  assert.equal(rpc.calls('thread/turns/list').length,2);
  for(const read of rpc.calls('thread/turns/list'))assert.equal(read.itemsView,'notLoaded');
  assert.equal(rpc.calls('turn/start').length,0);
  assert.equal(rpc.calls('turn/interrupt').length,0);
  assert.equal(rpc.answers.length,0);
});
test('no terminal preparation on busy, moving, stale or mismatched history',async t=>{
  for(const kind of ['provider','loaded','running','inProgress','moved','updated','race']){
    const {rpc}=session(t);
    if(kind==='loaded')rpc.loaded=[rpc.id];
    if(kind==='provider')rpc.provider='proxy';
    if(kind==='inProgress')rpc.last={id:rpc.turn,status:'inProgress'};
    rpc.intercept=m=>{
      if (m==='thread/list' && kind==='running')return {data:[{...rpc.thread(),status:{type:'active'}}]};
      if (m==='thread/list'&&rpc.calls(m).length===2) {
        if(kind==='moved')return {data:[{...rpc.thread(),cwd:rpc.cwd+'moved'}]};
        if(kind==='updated')return {data:[{...rpc.thread(),updatedAt:18}]};
        if(kind==='race')rpc.loaded=[rpc.id];
      }
    };
    await assert.rejects(prepareTerminal(rpc,'codex-plus',rpc.id),/occupied|missing/);
    assert.equal(rpc.calls('thread/resume').length,0);
    assert.equal(rpc.calls('thread/unsubscribe').length,0);
  }
});
test('TUI handoff is denied if Codex reports auto review, broader access, changed work or busy state',async t=>{
  for(const kind of ['reviewer','policy','write','extra','swap','cwd','empty','running','reply','approval','foreign','release']){
    const {rpc,ready}=session(t);
    rpc.intercept=m=>{
      if(m==='thread/unsubscribe' && kind==='release')return {status:'notSubscribed'};
      if(m!=='thread/resume')return;
      const r=ready();
      if(kind==='reviewer')r.approvalsReviewer='auto_review';
      if(kind==='policy')r.approvalPolicy='never';
      if(kind==='write')r.sandbox.type='workspaceWrite';
      if(kind==='extra')Object.assign(r.sandbox,{writableRoots:['extra']});
      if(kind==='swap')r.thread.id=randomUUID();
      if(kind==='cwd')r.cwd+='new';
      if(kind==='empty')r.thread.canAcceptDirectInput=false;
      if(kind==='running')r.thread.status.type='active';
      if(kind==='reply')rpc.last={id:randomUUID(),status:'completed'};
      if(kind==='approval')r.sandbox.networkAccess=true;
      if(kind==='foreign')r.thread.modelProvider='proxy';
      return r;
    };
    await assert.rejects(prepareTerminal(rpc,'codex-plus',rpc.id),/permission|profile|cwd|occupied/);
    assert.equal(rpc.calls('thread/unsubscribe').length,['foreign','swap'].includes(kind)?0:1);
    assert.equal(rpc.calls('turn/interrupt').length,0);
    assert.equal(rpc.calls('turn/start').length,0);
    assert.equal(rpc.answers.length,0);
  }
});
