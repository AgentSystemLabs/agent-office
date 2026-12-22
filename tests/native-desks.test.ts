import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { OfficeError } from '../src/server/native/rpc.js';
import { startFresh } from '../src/server/native/recovery.js';
import { officeOwns } from '../src/server/native/history.js';
import { nativeFixture, model, other, policy, tick } from './support/native-fixture.js';

test('blank employee has a temporary thread and real hook counts, no synthetic pending request', async t => {
  const {desk, info, native, rpc} = nativeFixture(t);
  await desk.start();
  assert.equal(info.status, 'idle');
  assert.equal(native.draft, true);
  assert.deepEqual(native.hooks, {total:2, disabled:1, review:1});
  assert.equal(native.pending, 0);
  assert.equal(native.effective?.sandbox,'readOnly');
  assert.equal(rpc.calls('turn/start').length,0);
  assert.equal(rpc.calls('thread/start')[0].config.thread_unload_delay_secs,0);
  assert.equal(rpc.requests.some(r => /trust|config\/write/.test(r.method)),false);
  assert.equal(officeOwns(rpc.id),true);
  await desk.command({worker:info.id,action:'release'});
  assert.equal(officeOwns(rpc.id),false);
  assert.equal(info.sessionId,undefined);
  assert.equal(native.effective,undefined);
  assert.equal(native.phase, 'released');
});

test('review indicator belongs only to an outstanding request on the exact thread and turn', async t => {
  const {desk, info, native, events, rpc, output} = nativeFixture(t);
  await desk.start('Save /model A+B');
  await tick();
  assert.equal(info.status,'working');
  assert.equal(native.draft,false);
  assert.equal(native.uncertain,false);
  const request = 'item/commandExecution/requestApproval';
  const input = {command: 'echo ORIGINAL_REQUEST', itemId: 'i1'};
  rpc.send(request,{...input, turnId: randomUUID()},1);
  rpc.send(request,{...input, threadId: randomUUID()},2);
  rpc.send('item/started',{item:{type:'commandExecution'}});
  assert.equal(info.status,'working');
  assert.equal(native.activityCode,'Running a command');
  assert.equal(native.pending,0);
  rpc.send(request,input,3);
  rpc.send(request,input,3);
  assert.equal(info.status,'needs_input');
  assert.equal(native.pending,1);
  assert.equal(native.activityCode,'Waiting for approval');
  assert.doesNotMatch(JSON.stringify(info)+output.join(''),/ORIGINAL_REQUEST/);
  assert.match(desk.reviews.list()[0].original,/ORIGINAL_REQUEST/);
  const expired = desk.reviews.list()[0].key;
  rpc.send('serverRequest/resolved',{requestId:3});
  assert.equal(info.status,'working');
  assert.equal(native.pending,0);
  await assert.rejects(desk.command({worker: info.id,action:'review',key:expired,decision:'accept'}),/expired/);
  rpc.send(request,input,4);
  const reply = {worker:info.id, action:'review',key:desk.reviews.list()[0].key,decision:'decline'} as const;
  await desk.command(reply);
  assert.equal(info.status,'working');
  await assert.rejects(desk.command(reply),/expired/);
  assert.deepEqual(rpc.answers,[{id:4,result:{decision:'decline'}}]);
  rpc.send(request,input,5);
  rpc.message('RESULT');
  rpc.message('RESULT');
  rpc.finish();
  rpc.send(request,input,6);
  rpc.send('turn/started',{turn:{id:rpc.turn}});
  assert.equal(info.status,'done');
  assert.equal(native.pending,0);
  assert.equal(native.activityCode,undefined);
  assert.equal(info.activity,undefined);
  assert.equal(native.confirmed,true);
  assert.equal(output.join('').split('RESULT').length,2);
  assert.deepEqual(events,['working','needs_input','working','needs_input','working','needs_input','done']);
});

test('a reply before turn/start acknowledgement is reconciled exactly once', async t => {
  const {desk, info, native, rpc, output} = nativeFixture(t);
  rpc.intercept = method => {
    if (method !== 'turn/start') return;
    rpc.send('turn/started',{turn:{id:rpc.turn}});
    rpc.message('EARLY_REPLY');
    rpc.finish();
    return {turn:{id:rpc.turn,status:'inProgress'}};
  };
  await desk.start('hello');
  await tick();
  assert.equal(info.status,'done');
  assert.equal(native.confirmed,true);
  assert.equal(output.join('').split('EARLY_REPLY').length,2);
  assert.equal(rpc.calls('turn/start').length,1);
});

test('external turn, even during submit, cannot be approved or interrupted by this worker', async t => {
  const {desk, native, rpc} = nativeFixture(t);
  rpc.intercept = method => {
    if (method !== 'turn/start') return;
    rpc.send('turn/started',{turn:{id:randomUUID()}});
    rpc.send('item/commandExecution/requestApproval',{command:'echo other'},99);
    return {turn:{id:rpc.turn,status:'inProgress'}};
  };
  await desk.start('hello');
  await tick();
  assert.equal(native.problem,'occupied');
  assert.equal(rpc.answers.length,0);
  assert.equal(rpc.calls('turn/interrupt').length,0);
  assert.equal(native.pending,0);
});

test('unclaimed native turn while idle closes subscription without taking it over', async t => {
  const {desk,rpc,info,native} = nativeFixture(t);
  await desk.start();
  rpc.send('turn/started', {turn:{id:randomUUID()}});
  await tick();
  assert.equal(native.problem,'occupied');
  assert.equal(info.status,'failed');
  assert.equal(rpc.calls('turn/interrupt').length,0);
  assert.equal(rpc.calls('thread/unsubscribe').length,1);
});

test('interrupted and failed turns pause queued work without marking a reply as verified', async t => {
  const {desk,info,native,rpc,prompts} = nativeFixture(t);
  await desk.start('first');
  await tick();
  assert.equal(desk.prompt('next'),undefined);
  assert.equal(desk.prompt('third'),undefined);
  await assert.rejects(desk.command({worker:info.id,action:'release'}),/busy/);
  await desk.command({worker:info.id,action:'cancel'});
  assert.equal(native.pending,0);
  assert.equal(native.paused,true);
  assert.equal(info.status,'cancelled');
  assert.equal(native.confirmed,false);
  assert.deepEqual(prompts,['first']);
  assert.ok(desk.prompt('must not jump the queue'));
  await desk.command({worker:info.id,action:'continue'});
  await tick();
  assert.deepEqual(prompts,['first','next']);
  rpc.finish('failed','invalid_encrypted_content');
  assert.equal(native.problem,'encrypted');
  assert.equal(native.paused,true);
  assert.equal(info.status,'failed');
  assert.equal(native.queued,1);
  await desk.command({worker:info.id,action:'continue'});
  await tick();
  rpc.message('last');
  rpc.finish();
  assert.deepEqual(prompts,['first','next','third']);
  assert.equal(native.queued,0);
  assert.equal(native.paused,false);
  assert.equal(native.problem,undefined);
  assert.equal(info.status,'done');
});

test('pending turn with a missed completion recovers only the matching header', async t => {
  const {desk,rpc,info,native} = nativeFixture(t);
  await desk.start('hello');
  await tick();
  rpc.send('item/fileChange/requestApproval',{itemId:'file'}, 1);
  rpc.last = {id:randomUUID(),status:'completed'};
  const check = () => (desk as unknown as {check(): Promise<void>}).check();
  await check();
  assert.equal(info.status,'needs_input');
  rpc.last = {id:rpc.turn,status:'completed'};
  await check();
  assert.equal(info.status,'done');
  assert.equal(native.pending,0);
  assert.equal(native.confirmed,false);
  assert.equal(rpc.calls('thread/turns/list')[0].itemsView,'notLoaded');
});

test('uncertain delivery pauses without replaying even when an earlier turn is done', async t => {
  const {desk,rpc,info,native} = nativeFixture(t);
  rpc.intercept = method => { if (method === 'turn/start') throw new OfficeError('timeout'); };
  await desk.start('one-time instruction');
  await tick();
  assert.equal(info.status,'failed');
  assert.equal(info.prompt,'one-time instruction');
  assert.equal(native.uncertain,true);
  assert.equal(native.interrupted,true);
  assert.equal(info.sessionId,rpc.id);
  assert.equal(rpc.calls('turn/start').length,1);

  const f = nativeFixture(t);
  f.info.sessionId=f.rpc.id;
  f.native.interrupted=f.native.uncertain=true;
  f.native.lastTurn = f.rpc.turn;
  f.rpc.last={id:f.rpc.turn,status:'completed'};
  await f.desk.start();
  await assert.rejects(f.desk.command({worker:f.info.id,action:'continue'}),/uncertain/);
  assert.equal(f.native.interrupted,true);
  assert.ok(f.desk.prompt('blocked'));
  await f.desk.command({worker:f.info.id,action:'acknowledge'});
  assert.equal(f.native.interrupted,false);
  assert.equal(f.rpc.calls('turn/start').length,0);
});

test('successfully completed interrupted turn does not get a redundant continuation', async t => {
  const {desk,rpc,info,native} = nativeFixture(t);
  info.sessionId = rpc.id;
  native.interrupted = true;
  native.lastTurn=rpc.turn;
  rpc.last = {id:rpc.turn,status:'completed'};
  await desk.start();
  assert.equal(info.status,'done');
  assert.equal(native.interrupted,false);
  assert.equal(rpc.calls('turn/start').length,0);
  await assert.rejects(desk.command({worker:info.id,action:'continue'}),/idle/);
});

test('an occupied, missing or wrong-profile history never falls back to a new thread',async t=>{
  for(const scenario of ['occupied','missing','profile']) {
    const {desk,rpc,info,native,worker} = nativeFixture(t);
    info.sessionId = rpc.id;
    if(scenario==='occupied')rpc.loaded=[rpc.id];
    else if(scenario==='missing')rpc.intercept=m=>m==='thread/list'?{data:[]}:undefined;
    else rpc.intercept=m=>m==='thread/resume'?{...rpc.settings(),thread:{...rpc.thread(),modelProvider:'proxy'}}:undefined;
    await desk.start('only if restored');
    assert.equal(info.status,'failed');
    assert.equal(native.problem,scenario);
    assert.equal(native.paused,true);
    assert.deepEqual(worker.nativeQueue,['only if restored']);
    assert.equal(info.sessionId,rpc.id);
    // Only a verified history entry may perform one ephemeral permission check.
    const checks=rpc.calls('thread/start');
    assert.equal(checks.filter(p=>!p.ephemeral).length,0);
    assert.equal(checks.length,scenario==='profile'?1:0);
    if (checks.length) assert.equal(rpc.calls('thread/unsubscribe').length,1);
    assert.equal(rpc.calls('turn/start').length,0);
  }
});

test('model updates use supported efforts and native acknowledgement before display',async t=>{
  const {desk,rpc,info,native} = nativeFixture(t);
  await desk.start();
  assert.equal(info.model,model);
  const change={worker:info.id,action:'settings',permission:'inherit',model:other} as const;
  await assert.rejects(desk.command({...change,effort:'high'}),/effort/);
  assert.equal(rpc.calls('thread/settings/update').length,0);
  await desk.command({...change,effort:'ultra'});
  assert.equal(info.model,other);
  assert.equal(info.effort,'ultra');
  assert.equal(native.changing,false);
  await desk.command({...change,model:'manual-id'});
  assert.equal(info.model,'manual-id');
  assert.equal(info.effort,undefined);
  assert.equal(native.confirmed,false);
  assert.ok(desk.prompt('next')===undefined);
  await tick();
  rpc.send('model/rerouted',{toModel:model});
  rpc.message('reply');
  rpc.finish();
  assert.equal(info.model,model);
  assert.equal(native.confirmed,false);
});

test('no inherited or unsolicited complete access and no new task after policy mismatch',async t=>{
  const {desk,rpc,info,native} = nativeFixture(t);
  await desk.start();
  await assert.rejects(desk.command({worker:info.id,action:'settings',permission:'full'}),/permission/);
  rpc.send('thread/settings/updated',{threadSettings:{...rpc.settings(),...policy(':danger-full-access')}});
  assert.equal(native.problem,'unsafe');
  assert.equal(native.effective,undefined);
  assert.equal(info.status,'failed');
  assert.ok(desk.prompt('blocked'));
  assert.equal(rpc.calls('turn/start').length,0);
});

test('thread settings and hook metadata are checked before any prompt',async t=>{
  for(const problem of ['cwd','profile','unsafe']) {
    const {desk,rpc,native}=nativeFixture(t);
    rpc.intercept=method=>method==='thread/start'?{ ...rpc.settings(), thread:rpc.thread(), ...(
      problem==='cwd'?{cwd:process.cwd()}:problem==='profile'?{modelProvider:'proxy'}:policy(':danger-full-access'))}:undefined;
    await desk.start('pending');
    assert.equal(native.problem,problem);
    assert.equal(rpc.calls('turn/start').length,0);
  }
});

test('hook listing unavailable does not prevent an ordinary reply or leave a red flag',async t=>{
  const {desk,rpc,native,info}=nativeFixture(t);
  rpc.intercept=method=>{if(method==='hooks/list')throw new OfficeError('unsupported')};
  await desk.start('Save');
  await tick();
  assert.equal(native.hooks,undefined);
  assert.equal(native.activityCode,undefined);
  assert.equal(info.activity,'Save');
  rpc.message('Done');
  rpc.finish();
  assert.equal(native.pending,0);
  assert.equal(info.status,'done');
});

test('a foreign active header, non-writable thread or changed profile never receives a prompt',async t=>{
  for (const kind of ['active','direct','profile','folder','model','effort']) {
    const {desk,rpc,worker,native,prompts}=nativeFixture(t);
    await desk.start();
    rpc.intercept=m=>m!=='thread/read'?undefined:{thread:{
      ...rpc.thread(),status:{type:kind==='active'?'active':'idle'},canAcceptDirectInput:kind!=='direct',
      modelProvider:kind==='profile'?'proxy':'openai',cwd:kind==='folder'?process.cwd():rpc.cwd,
      model:kind==='model'?other:model,reasoningEffort:kind==='effort'?'high':'low',
    }};
    desk.prompt('pending');
    await tick();
    assert.equal(rpc.calls('thread/read')[0].includeTurns,false);
    assert.equal(rpc.calls('turn/start').length,0);
    assert.equal(rpc.calls('turn/interrupt').length,0);
    assert.deepEqual(prompts,[]);
    assert.deepEqual(worker.nativeQueue,['pending']);
    assert.equal(native.paused,true);
    assert.equal(native.problem,kind==='folder'?'cwd':kind==='active'||kind==='direct'?'occupied':kind);
  }
});

test('after a foreign completed turn the next instruction stays local',async t=>{
  const {desk,rpc,worker,native}=nativeFixture(t);
  await desk.start('first');
  await tick();
  rpc.finish();
  rpc.last={id:randomUUID(),status:'completed'};
  desk.prompt('second');
  await tick();
  assert.equal(rpc.calls('turn/start').length,1);
  assert.equal(native.problem,'occupied');
  assert.deepEqual(worker.nativeQueue,['second']);
});

test('an unsolicited workspace grant does not replace inherited read-only access',async t=>{
  const {desk,rpc,native}=nativeFixture(t);
  await desk.start();
  rpc.send('thread/settings/updated',{threadSettings:rpc.settings(':workspace')});
  assert.equal(native.problem,'permission');
  assert.equal(native.effective,undefined);
  assert.equal(native.phase,'unavailable');
  assert.ok(desk.prompt('no'));
});

test('a missing session requires explicit recovery, retaining the original reference and unsent work',async t=>{
  const {info,worker,native,rpc}=nativeFixture(t);
  worker.native=undefined;
  info.prompt='Save original';
  info.task={name:'Save',summary:'Check state'};
  info.status='failed';
  info.sessionId=rpc.id;
  Object.assign(native,{permission:'workspace',phase:'unavailable',problem:'missing',uncertain:true,interrupted:true,queued:1});
  let resume=0;
  const workers={get:()=>info,nativeDesk:()=>worker.native,resume:(id:string,prompt?:string)=>{
    assert.equal(id,info.id);
    assert.equal(prompt,undefined);
    resume++;
    return undefined;
  }};
  const command={worker:info.id,action:'start-fresh',previous:rpc.id,checked:true} as const;
  await assert.rejects(startFresh(workers,info,{...command,checked:false as never}),/session/);
  await assert.rejects(startFresh(workers,info,{...command,previous:randomUUID()}),/session/);
  native.problem='occupied';
  await assert.rejects(startFresh(workers,info,command),/occupied/);
  assert.equal(resume,0);
  native.problem='missing';
  await startFresh(workers,info,command);
  assert.equal(info.sessionId,undefined);
  assert.equal(info.prompt,'Save original');
  assert.equal(info.task.name,'Save');
  assert.equal(info.native?.previousSession,rpc.id);
  assert.equal(info.native?.permission,'read-only');
  assert.equal(info.native?.paused,true);
  assert.equal(resume,1);
  await assert.rejects(startFresh(workers,info,command),/session/);
});

test('explicit encrypted-content recovery releases the failed thread, never copying the conversation',async t=>{
  const {info,worker,rpc,desk}=nativeFixture(t);
  await desk.start('recover carefully');
  await tick();
  rpc.finish('failed','invalid_encrypted_content');
  const workers={get:()=>info,nativeDesk:()=>worker.native,resume:()=>undefined};
  await startFresh(workers,info,{action:'start-fresh',worker:info.id,previous:rpc.id,checked:true});
  assert.equal(info.native?.previousSession,rpc.id);
  assert.equal(info.native?.permission,'read-only');
  assert.equal(rpc.calls('thread/unsubscribe').length,1);
  assert.equal(rpc.calls('turn/start').length,1);
  assert.ok(rpc.requests.every(r=>!r.method.includes('delete') && !r.method.includes('fork')));
});

test('a failed durable save keeps the draft with its owner and prevents sending',async t=>{
  const {ctx,desk,rpc,native,worker,info}=nativeFixture(t);
  await desk.start();
  ctx.persist=()=>false;
  assert.match(desk.prompt('browser still owns this')!,/save worker progress/);
  assert.equal(worker.nativeQueue?.length,0);
  assert.equal(native.queued,0);
  assert.equal(info.status,'idle');
  assert.equal(rpc.calls('turn/start').length,0);
  ctx.persist=()=>!native.uncertain;
  const text='  original\n/model unchanged  ';
  assert.equal(desk.prompt(text),undefined);
  await tick();
  assert.equal(info.status,'failed');
  assert.equal(native.problem,'storage');
  assert.equal(native.paused,true);
  assert.equal(native.draft,true);
  assert.equal(native.uncertain,false);
  assert.deepEqual(worker.nativeQueue,[text]);
  assert.equal(rpc.calls('turn/start').length,0);
  ctx.persist=()=>true;
  await desk.command({worker:info.id,action:'continue'});
  await tick();
  assert.equal(rpc.calls('turn/start').length,1);
  assert.equal(rpc.calls('turn/start')[0].input[0].text,text);
  assert.equal(native.problem,undefined);
  rpc.finish();
  assert.equal(info.status,'done');
});

test('continuation never replaces the original task or last user instruction',async t=>{
  const {desk,rpc,info,native,prompts}=nativeFixture(t);
  info.sessionId=rpc.id;
  info.prompt='Save\nOriginal task';
  info.task={name:'Save',summary:'Original task'};
  native.interrupted=true;
  native.lastTurn=rpc.turn;
  rpc.last={id:rpc.turn,status:'interrupted'};
  await desk.start();
  assert.equal(rpc.calls('turn/start').length,0);
  await desk.command({worker:info.id,action:'continue'});
  await tick();
  assert.equal(rpc.calls('turn/start').length,1);
  assert.match(rpc.calls('turn/start')[0].input[0].text,/先核對前次進度/);
  assert.equal(info.prompt,'Save\nOriginal task');
  assert.deepEqual(info.task,{name:'Save',summary:'Original task'});
  assert.deepEqual(prompts,[]);
  rpc.finish();
  assert.equal(native.interrupted,false);
});

test('settings verify the thread is still idle immediately before any write',async t=>{
  const {desk,rpc,info,native}=nativeFixture(t);
  await desk.start();
  rpc.intercept=m=>m==='thread/read'?{thread:{...rpc.thread(),status:{type:'active'},canAcceptDirectInput:true}}:undefined;
  await assert.rejects(desk.command({action:'settings',worker:info.id,permission:'inherit'}),/occupied/);
  assert.equal(native.problem,'occupied');
  assert.equal(native.phase,'unavailable');
  assert.equal(rpc.calls('thread/settings/update').length,0);
  assert.equal(rpc.calls('turn/interrupt').length,0);
});

test('paused items can be checked or explicitly discarded without sending or touching history',async t=>{
  const {desk,ctx,rpc,info,native,worker}=nativeFixture(t);
  await desk.start('original');
  await tick();
  assert.equal(desk.prompt(' keep\n/model Save '),undefined);
  assert.equal(desk.prompt('remove'),undefined);
  assert.throws(()=>desk.pausedItems(),/busy/);
  rpc.finish('interrupted');
  assert.equal(native.paused,true);
  const discard=(key:string)=>desk.command({worker:info.id,action:'discard',key,checked:true});
  const stale=desk.pausedItems();
  desk.pausedItems();
  await assert.rejects(discard(stale[0].key),/expired/);
  ctx.persist=()=>false;
  await assert.rejects(discard(desk.pausedItems()[1].key),/storage/);
  assert.deepEqual(worker.nativeQueue,[' keep\n/model Save ','remove']);
  ctx.persist=()=>true;
  const view=desk.pausedItems();
  await discard(view[1].key);
  assert.deepEqual(worker.nativeQueue,[' keep\n/model Save ']);
  assert.equal(native.paused,true);
  await assert.rejects(discard(view[1].key),/expired/);
  await discard(desk.pausedItems()[0].key);
  assert.equal(native.paused,false);
  assert.equal(native.queued,0);
  assert.equal(rpc.calls('turn/start').length,1);
  assert.equal(info.prompt,'original');
  assert.equal(rpc.calls('thread/archive').length,0);
});

test('a changed runtime workspace or remote executor cannot receive a local worker prompt',async t=>{
  for(const kind of ['extra','remote','different']){
    const {desk,dir,info,native,rpc}=nativeFixture(t);
    await desk.start();
    assert.deepEqual(rpc.calls('thread/start')[0].runtimeWorkspaceRoots,[dir]);
    const env={environmentId:kind==='remote'?'another':'local',cwd:kind==='different'?dir+'2':dir,
      runtimeWorkspaceRoots:kind==='extra'?[dir,dir+'2']:[dir]};
    rpc.intercept=m=>m==='thread/read'?{thread:{...rpc.thread(),status:{type:'idle'},canAcceptDirectInput:true,environments:[env]}}:undefined;
    desk.prompt('keep this local');
    await tick();
    assert.equal(info.status,'failed');
    assert.equal(native.problem,'cwd');
    assert.equal(native.paused,true);
    assert.equal(rpc.calls('turn/start').length,0);
  }
});

test('a failed encrypted turn remains recoverable after reconnect without exposing native error details',async t=>{
  const {info,native,rpc,desk}=nativeFixture(t);
  info.sessionId=rpc.id;
  rpc.last={id:rpc.turn,status:'failed',error:{message:'invalid_encrypted_content private details'}};
  await desk.start();
  assert.equal(info.status,'failed');
  assert.equal(native.problem,'encrypted');
  assert.equal(native.pending,0);
  assert.doesNotMatch(JSON.stringify(info),/private details/);
  assert.equal(rpc.calls('turn/start').length,0);
});

test('a change to inherited permissions cannot substitute an unrelated profile while settings are pending', async t=>{
  for (const field of ['sandbox','granular','network','extra','temporary']) {
    const {desk,rpc,info,native}=nativeFixture(t);
    await desk.start();
    const config={...rpc.settings(':workspace'),
      approvalPolicy:{granular:{sandbox_approval:true,rules:true,skill_approval:true,request_permissions:true,mcp_elicitations:true}},
      sandbox:{...policy(':workspace').sandbox,writableRoots:[] as string[],excludeTmpdirEnvVar:true,excludeSlashTmp:true}};
    rpc.intercept=(method,params)=>{
      if (method==='thread/start' && params.ephemeral) return {...config,thread:{...rpc.thread(),id:randomUUID(),ephemeral:true}};
      if (method==='thread/settings/update') {
        const received=structuredClone(config);
        if(field==='granular') received.approvalPolicy.granular.sandbox_approval=false;
        if(field==='network') received.sandbox.networkAccess=true;
        if(field==='sandbox') received.sandbox.type='readOnly';
        if(field==='extra') received.sandbox.writableRoots=['other'];
        if(field==='temporary') received.sandbox.excludeTmpdirEnvVar=false;
        rpc.send('thread/settings/updated',{threadSettings:received});
        return {};
      }
    };
    await assert.rejects(desk.command({worker:info.id,action:'settings',permission:'inherit',model:other}));
    assert.equal(native.problem,'permission');
    assert.equal(native.phase,'unavailable');
    assert.equal(native.effective,undefined);
    assert.ok(desk.prompt('blocked'));
    assert.equal(rpc.calls('turn/start').length,0);
  }
});

test('a wrong model or reasoning level acknowledged during a change is never used for the next task', async t=>{
  for(const field of ['model','effort']){
    const {desk,rpc,native,info}=nativeFixture(t);
    await desk.start();
    rpc.intercept=method=>{
      if(method==='thread/settings/update'){
        rpc.send('thread/settings/updated',{threadSettings:{...rpc.settings(),model:field==='model'?model:other,effort:field==='effort'?'low':'ultra'}});
        return {};
      }
    };
    await assert.rejects(desk.command({worker:info.id,action:'settings',permission:'inherit',model:other,effort:'ultra'}),new RegExp(field));
    assert.equal(native.phase,'unavailable');
    assert.equal(native.problem,field);
    assert.ok(desk.prompt('blocked'));
    assert.equal(rpc.calls('turn/start').length,0);
  }
});

test('blank or unidentifiable messages never verify a model', async t=>{
  const {desk, rpc, native}=nativeFixture(t);
  await desk.start('check');
  await tick();
  rpc.message('  ');
  rpc.send('item/completed',{item:{type:'agentMessage',text:'missing item id'}});
  rpc.finish();
  assert.equal(native.confirmed,false);
});

test('a failed save keeps delivery verification and queue holds in place',async t=>{
  const {desk,ctx,worker,rpc,info,native}=nativeFixture(t);
  await desk.start();
  worker.nativeQueue!.push('later');
  native.queued=1;
  native.uncertain=native.interrupted=native.paused=true;
  ctx.persist=()=>false;
  await assert.rejects(desk.command({action:'acknowledge',worker:info.id}),/storage/);
  assert.equal(native.uncertain,true);
  assert.equal(native.interrupted,true);
  assert.equal(native.paused,true);
  ctx.persist=()=>true;
  await desk.command({action:'acknowledge',worker:info.id});
  assert.equal(native.uncertain,false);
  ctx.persist=()=>false;
  await assert.rejects(desk.command({action:'continue',worker:info.id}),/storage/);
  assert.equal(native.paused,true);
  assert.equal(rpc.calls('turn/start').length,0);
  assert.deepEqual(worker.nativeQueue,['later']);
});
