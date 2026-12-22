import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeFixture, tick, model } from './support/native-fixture.js';
import { OfficeError } from '../src/server/native/rpc.js';
import { startFresh } from '../src/server/native/recovery.js';
import { canReplaceDetached } from '../src/shared/codex-office.js';

test('encrypted content rejected during resume allows only a separate, explicitly confirmed empty desk',async t=>{
  const {desk,rpc,info,native,worker}=nativeFixture(t);
  info.sessionId=rpc.id;
  info.prompt='previous assignment';
  const prompt='unsubmitted draft';
  rpc.intercept=method=>{if(method==='thread/resume')throw new OfficeError('encrypted')};
  await desk.start(prompt);
  await tick();
  assert.equal(native.problem,'encrypted');
  assert.equal(native.phase,'unavailable');
  assert.equal(native.paused,true);
  assert.ok(canReplaceDetached(native));
  assert.equal(rpc.calls('turn/start').length,0);
  assert.equal(worker.native,undefined);
  assert.deepEqual(worker.nativeQueue,[prompt]);
  const msg={worker:info.id,action:'start-fresh',previous:rpc.id,checked:true} as const;
  let count=0;
  const workers={get:()=>info,nativeDesk:()=>worker.native,resume:(id:string,text?:string)=>{
    assert.equal(id,info.id);
    assert.equal(text,undefined);
    assert.equal(info.native?.permission,'read-only');
    count++;
    return undefined;
  }};
  await assert.rejects(startFresh(workers,info,{...msg,checked:false as never}),/session/);
  for(const problem of ['occupied','profile','connection','unsafe','permission']) {
    native.problem=problem;
    assert.equal(canReplaceDetached(native),false);
    await assert.rejects(startFresh(workers,info,msg),/occupied/);
  }
  assert.equal(count,0);
  native.problem='encrypted';
  await startFresh(workers,info,msg);
  assert.equal(count,1);
  assert.equal(info.prompt,'previous assignment');
  assert.equal(info.native?.previousSession,rpc.id);
  assert.equal(info.native?.phase,'connecting');
  assert.equal(info.native?.permission,'read-only');
  assert.equal(info.native?.paused,true);
  assert.equal(info.native?.queued,1);
  assert.deepEqual(worker.nativeQueue,[prompt]);
  assert.equal(info.sessionId,undefined);
  assert.equal(rpc.calls('turn/start').length,0);
});

test('an unrelated settings change cannot make a failed encrypted turn appear repaired',async t=>{
  const {desk,rpc,info,native}=nativeFixture(t);
  await desk.start('only once');
  await tick();
  rpc.finish('failed','invalid_encrypted_content');
  await desk.command({action:'settings',worker:info.id,permission:'read-only',model,effort:'low'});
  assert.equal(native.problem,'encrypted');
  assert.equal(info.status,'failed');
  assert.equal(rpc.calls('turn/start').length,1);
});
