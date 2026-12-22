import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { nativeFixture, tick } from './support/native-fixture.js';

test('resume overrides sticky session permissions with the defaults of the selected folder',async t=>{
  const {desk,rpc,info,native,dir}=nativeFixture(t);
  info.sessionId=rpc.id;
  const sample=randomUUID();
  rpc.intercept=(method,params)=>{
    if (method==='thread/start' && params.ephemeral) {
      assert.equal(params.cwd,dir);
      assert.deepEqual(params.runtimeWorkspaceRoots,[dir]);
      return {...rpc.settings(),thread:{...rpc.thread(),ephemeral:true,id:sample}};
    }
    if (method==='thread/resume') {
      // Native Codex can retain a previous workspace grant when no permissions are specified.
      return {...rpc.settings(params.permissions??':workspace',params.approvalsReviewer??'auto_review'),thread:rpc.thread()};
    }
  };
  await desk.start();
  assert.equal(native.effective?.sandbox,'readOnly');
  assert.equal(native.effective?.reviewer,'user');
  assert.equal(native.permission,'inherit');
  assert.equal(native.phase,'connected');
  assert.equal(info.sessionId,rpc.id);
  assert.deepEqual(rpc.calls('thread/unsubscribe'),[{threadId:sample}]);
  assert.equal(rpc.calls('thread/resume')[0].permissions,':read-only');
  assert.equal(rpc.calls('thread/resume')[0].approvalPolicy,'on-request');
  assert.equal(rpc.calls('thread/resume')[0].approvalsReviewer,'user');
  assert.equal(rpc.calls('turn/start').length,0);
});

test('a stale workspace grant or reviewer returned on resume cannot receive work',async t=>{
  for(const mismatch of ['sandbox','reviewer','root','network']) {
    const {desk,rpc,info,native,worker}=nativeFixture(t);
    info.sessionId=rpc.id;
    rpc.intercept=method=>{
      if (method!=='thread/resume')return;
      const unexpectedly=rpc.settings(mismatch==='sandbox'?':workspace':':read-only',mismatch==='reviewer'?'auto_review':'user');
      if (mismatch==='root') Object.assign(unexpectedly.sandbox,{writableRoots:['unexpected']});
      if (mismatch==='network') unexpectedly.sandbox.networkAccess=true;
      return {...unexpectedly,thread:rpc.thread()};
    };
    await desk.start('keep paused');
    await tick();
    assert.equal(native.phase,'unavailable');
    assert.equal(native.problem,'permission');
    assert.equal(native.effective,undefined);
    assert.equal(native.paused,true);
    assert.deepEqual(worker.nativeQueue,['keep paused']);
    assert.equal(rpc.calls('turn/start').length,0);
  }
});

test('unsafe, occupied or unidentified defaults abort before a history session is resumed',async t=>{
  for(const bad of ['full','notEphemeral','same','provider','busy','occupiedAfterCheck','moved']){
    const {desk,rpc,info,native}=nativeFixture(t);
    info.sessionId=rpc.id;
    rpc.intercept=(method,params)=>{
      if(method==='thread/list' && bad==='moved' && rpc.calls('thread/list').length===2)
        return {data:[{...rpc.thread(),cwd:rpc.cwd+'new'}]};
      if(method!=='thread/start'||!params.ephemeral)return;
      if (bad==='occupiedAfterCheck') rpc.loaded=[rpc.id];
      return {...rpc.settings(bad==='full'?':danger-full-access':':read-only'),thread:{
        ...rpc.thread(), id:bad==='same'?rpc.id:randomUUID(),ephemeral:bad!=='notEphemeral',
        modelProvider:bad==='provider'?'proxy':'openai',status:{type:bad==='busy'?'active':'idle'},
      }};
    };
    await desk.start('do not send');
    assert.equal(native.phase,'unavailable');
    assert.equal(native.paused,true);
    assert.equal(rpc.calls('turn/start').length,0);
    assert.equal(rpc.calls('thread/resume').length,0);
    assert.ok(!rpc.calls('thread/unsubscribe').some(x=>x.threadId===rpc.id));
  }
});

test('the legacy sandbox protocol has a distinct resume shape and still verifies the result',async t=>{
  const {desk,rpc,info,native}=nativeFixture(t);
  info.sessionId=rpc.id;
  rpc.intercept=(method,params)=>{
    if(method==='thread/start' && params.ephemeral)return {...rpc.settings(),activePermissionProfile:null,thread:{...rpc.thread(),id:randomUUID(),ephemeral:true}};
    if(method==='thread/resume')return {...rpc.settings(),activePermissionProfile:null,thread:rpc.thread()};
  };
  await desk.start();
  assert.equal(native.effective?.sandbox,'readOnly');
  const sent=rpc.calls('thread/resume')[0];
  assert.equal(sent.sandbox,'read-only');
  assert.equal('sandboxPolicy' in sent,false);
  assert.equal('permissions' in sent,false);
});

test('an explicit release lowers a confirmed full profile before handing off the native session',async t=>{
  const {desk,rpc,info,native}=nativeFixture(t);
  native.permission='full';
  await desk.start('fake turn',true);
  await tick();
  rpc.finish();
  assert.equal(native.effective?.sandbox,'dangerFullAccess');
  await desk.command({worker:info.id,action:'release'});
  const updated=rpc.calls('thread/settings/update');
  assert.equal(updated.length,1);
  assert.equal(updated[0].permissions,':read-only');
  assert.equal(updated[0].approvalPolicy,'on-request');
  assert.equal(updated[0].approvalsReviewer,'user');
  assert.ok(rpc.requests.findIndex(x=>x.method==='thread/settings/update')<rpc.requests.findIndex(x=>x.method==='thread/unsubscribe'));
  assert.equal(native.phase,'released');
  assert.equal(native.permission,'read-only');
});

test('explicit access modes do not sample or assume the defaults of the old session',async t=>{
  const {desk,rpc,info,native}=nativeFixture(t);
  info.sessionId=rpc.id;
  native.permission='read-only';
  await desk.start();
  assert.equal(rpc.calls('thread/start').length,0);
  assert.equal(rpc.calls('thread/resume')[0].permissions,':read-only');
  assert.equal(native.effective?.sandbox,'readOnly');
  assert.equal(native.phase,'connected');
});
