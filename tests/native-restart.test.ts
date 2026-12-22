import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdirSync, existsSync, readFileSync, readdirSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { restoreWorkers, saveWorkers } from '../src/server/workers/persist.js';
import { workingFolder } from '../src/server/native/history.js';
import { saveState } from '../src/server/workers/state-file.js';
import { TaskQueue, type QueueEvents, type QueueWorkers } from '../src/server/queue.js';
import { WorkerLaunchers } from '../src/server/workers/launchers.js';
import type { Worker } from '../src/server/workers/types.js';
import { nativeFixture, tick } from './support/native-fixture.js';
import { loadConfig } from '../src/server/config.js';

function setup(t: TestContext) {
  const f=nativeFixture(t);
  const data=path.join(f.dir,'Data'),work=path.join(f.dir,'Projects'),plus=path.join(f.dir,'Plus'),fly=path.join(f.dir,'Fly');
  for (const folder of [data,work,plus,fly]) mkdirSync(folder);
  const env: Record<string,string> = {AGENT_OFFICE_CODEX_NATIVE:'1',AGENT_OFFICE_LOCAL_ONLY:'1',AGENT_OFFICE_DATA_ROOT:data,AGENT_OFFICE_WORK_ROOT:work,AGENT_OFFICE_PLUS_HOME:plus,AGENT_OFFICE_FLY_HOME:fly};
  for(const [key,value] of Object.entries(env)){
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old});
  }
  const file=path.join(data,'workers.json');
  const restore=()=>{
    const map=new Map<string,Worker>();
    restoreWorkers(file,map,'codex-plus',id=>[...map.values()].some(w=>w.info.deskId===id));
    return map;
  };
  const events: QueueEvents={
    update(){},toast(){},claimIssue:async()=>undefined,refreshGitHub(){},hiringPaused:()=>undefined,emptied(){}
  };
  return {...f,file,data,work,plus,fly,restore,events};
}

test('blank and released employees survive restart without invented history or retained full access',async t=>{
  const {file,worker,info,native,restore,work}=setup(t);
  info.sessionId=randomUUID();
  Object.assign(native,{permission:'full',draft:true,phase:'connected',cwd:work,effective:{sandbox:'dangerFullAccess'},confirmed:true});
  worker.nativeQueue=['Save', ' work\n/model test '];
  assert.equal(saveWorkers(file,[worker],false),true);
  const saved=readFileSync(file,'utf8');
  assert.doesNotMatch(saved,/dangerFullAccess|full|hookToken|effective|pending|confirmed/);
  const blank=restore().get(info.id)!;
  assert.equal(blank.info.sessionId,undefined);
  assert.equal(blank.info.native?.permission,'read-only');
  assert.equal(blank.info.native?.cwd,work);
  assert.equal(blank.info.native?.phase,'connecting');
  assert.deepEqual(blank.nativeQueue,worker.nativeQueue);
  assert.equal(blank.info.native?.paused,true,'even a preflight queue must not be sent automatically on restart');
  native.draft=false;
  native.phase='released';
  saveWorkers(file,[worker],true);
  const released=restore().get(info.id)!;
  assert.equal(released.info.sessionId,info.sessionId);
  assert.equal(released.info.native?.phase,'released');
  assert.equal(released.info.native?.effective,undefined);
});

test('legacy Codex session migrates in memory only, keeping model, task and history',t=>{
  const {file,restore,info}=setup(t);
  const sessionId=randomUUID();
  const task={name:'Save',summary:'Office /model'};
  const legacy=[{id:info.id,deskId:'desk-1',provider:'codex-fly',model:'existing-model',effort:'ultra',sessionId,task,prompt:'Save',midTurn:false}];
  writeFileSync(file,JSON.stringify(legacy));
  const mapped=restore().get(info.id)!.info;
  assert.equal(mapped.provider,'codex-fly');
  assert.equal(mapped.native?.permission,'inherit');
  assert.equal(mapped.sessionId,sessionId);
  assert.equal(mapped.effort,'ultra');
  assert.deepEqual(mapped.task,task);
  assert.equal(readFileSync(file,'utf8'),JSON.stringify(legacy));
});

test('original state stays intact after malformed input, unknown provider or colliding records',t=>{
  const {file,info,restore}=setup(t);
  const row={id:info.id,deskId:'desk-1',provider:'codex-plus'};
  for(const raw of ['[', '{}', '[{}]', JSON.stringify([row,row]),JSON.stringify([row,{...row,id:'second'}]),JSON.stringify([{...row,provider:'unknown'}]),JSON.stringify([{...row,sessionId:'not-a-thread'}]),JSON.stringify([{...row,nativeQueue:[null]}])]){
    writeFileSync(file,raw);
    assert.throws(restore,/workers.json/);
    assert.equal(readFileSync(file,'utf8'),raw);
  }
  saveState(file,[row]);
  const prior=readFileSync(file,'utf8');
  assert.throws(()=>saveState(file,{test:1n}));
  assert.equal(readFileSync(file,'utf8'),prior);
  assert.equal(readdirSync(path.dirname(file)).some(f=>f.endsWith('.tmp')),false);
});

test('interrupted worker queue, task and uncertainty survive a full shutdown without replay',t=>{
  const {file,worker,info,native,restore}=setup(t);
  info.status='needs_input';
  info.prompt='resume once';
  info.task={name:'integrate',summary:'pending'};
  info.sessionId=randomUUID();
  native.uncertain=true;
  native.pending=2;
  native.paused=true;
  worker.nativeQueue=['next'];
  saveWorkers(file,[worker],true);
  const loaded=restore().get(info.id)!;
  assert.equal(loaded.info.status,'offline');
  assert.equal(loaded.info.native?.pending,undefined);
  assert.equal(loaded.info.native?.interrupted,true);
  assert.equal(loaded.info.native?.uncertain,true);
  assert.equal(loaded.info.native?.paused,true);
  assert.equal(loaded.info.native?.queued,1);
  assert.deepEqual(loaded.info.task,info.task);
  assert.equal(loaded.info.prompt,'resume once');
});

test('active queue recovers after restart, waiting for a real outcome instead of a synthetic exit',t=>{
  const {data,events,info,native}=setup(t);
  let count=0;
  const workers:QueueWorkers={defaultProvider:'codex-plus',list:()=>[info],deskOccupied:()=>false,spawn(...args){
    count++;
    assert.deepEqual(args[12],{permission:'read-only'});
    assert.equal(args[2],' Save\n /model test ');
    return info;
  },kill:async()=>({})};
  let q=new TaskQueue(data,workers,false,events);
  t.after(()=>q.shutdown());
  assert.ok(q.add('bad','test',undefined,undefined,'codex-plus',undefined,undefined,undefined,'full' as never));
  assert.equal(q.add(' Save\n /model test ','test',undefined,undefined,'codex-plus',undefined,undefined,undefined,'read-only'),undefined);
  assert.equal(count,1);
  q.shutdown();
  info.status='offline';
  native.phase='connecting';
  q=new TaskQueue(data,workers,false,events);
  q.pump();
  assert.equal(q.state().tasks[0].status,'running');
  native.phase='connected';
  native.interrupted=true;
  info.status='failed';
  q.onWorker(info);
  assert.equal(q.state().tasks[0].status,'running');
  native.interrupted=false;
  info.status='working';
  info.model='new-id';
  info.effort='medium';
  q.onWorker(info);
  assert.equal(q.state().tasks[0].model,'new-id');
  info.status='done';
  q.onWorker(info);
  assert.equal(q.state().tasks[0].outcome,'done');
  assert.equal(count,1);
});

test('invalid queue cannot authorize full access or silently discard entries',t=>{
  const {data,events}=setup(t);
  const file=path.join(data,'queue.json');
  for(const tasks of [null,[{prompt:'Save'}],[{id:'one',provider:'codex-plus',permission:'full',title:'Save',prompt:'Save'}],[{id:'one',provider:'unknown',title:'Save',prompt:'Save'}]]){
    const raw=JSON.stringify({tasks});
    writeFileSync(file,raw);
    assert.throws(()=>new TaskQueue(data,{} as QueueWorkers,false,events),/queue.json/);
    assert.equal(readFileSync(file,'utf8'),raw);
  }
});

test('new employees have separate work folders, no credential, office or symlink aliases',t=>{
  const {data,work,plus,fly,info}=setup(t);
  const a=workingFolder(data,info.id),b=workingFolder(data,'111111111111');
  assert.notEqual(a,b);
  assert.equal(a,realpathSync.native(path.join(work,info.id)));
  for (const dir of [plus,fly,path.dirname(fly),data,path.parse(work).root,'relative','//server/share','missing']){
    assert.throws(()=>workingFolder(data,info.id,dir),/cwd/);
  }
  const alias=path.join(work,'alias');
  symlinkSync(plus,alias,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>workingFolder(data,info.id,alias),/cwd/);
  const tree=path.join(work,'demo','.agent-office','worktrees','worker-0123');
  mkdirSync(tree,{recursive:true});
  assert.throws(()=>workingFolder(data,info.id,tree),/cwd/);
  assert.equal(workingFolder(tree,info.id,undefined,true),realpathSync.native(tree));
  assert.throws(()=>workingFolder(path.dirname(tree),info.id,undefined,true),/cwd/);
  assert.throws(()=>workingFolder(plus,info.id,undefined,true),/cwd/);
});

test('a dual native launch does not install, execute or replace existing PTY hooks',async t=>{
  const {data}=setup(t);
  const filename=path.join(data,'agent-office-codex-hook.cjs');
  writeFileSync(filename,'untrusted example');
  new WorkerLaunchers(data,'acp');
  await tick();
  assert.deepEqual(readdirSync(data),['agent-office-codex-hook.cjs']);
  assert.equal(readFileSync(filename,'utf8'),'untrusted example');
});

test('unreadable office config does not become a new password or empty configuration',t=>{
  const {data}=setup(t);
  const state=path.join(data,'.agent-office');
  mkdirSync(state);
  const config=path.join(state,'config.json');
  writeFileSync(config,'{');
  assert.throws(()=>loadConfig([data,'--no-open']),/格式錯誤/);
  assert.equal(readFileSync(config,'utf8'),'{');
  assert.equal(existsSync(path.join(state,'workers.json')),false);
});

test('no directory is created through a redirected projects root',t=>{
  const {work,data,plus,info}=setup(t);
  const redirected=path.join(work,'redirected');
  symlinkSync(plus,redirected,process.platform==='win32'?'junction':'dir');
  process.env.AGENT_OFFICE_WORK_ROOT=redirected;
  assert.throws(()=>workingFolder(data,info.id),/cwd/);
  assert.deepEqual(readdirSync(plus),[]);
});

test('a queued first turn stays assigned if its provider cannot connect',t=>{
  const {data,events,info,native}=setup(t);
  const workers:QueueWorkers={defaultProvider:'codex-plus',list:()=>[info],deskOccupied:()=>false,spawn:()=>info,kill:async()=>({})};
  const queue=new TaskQueue(data,workers,false,events);
  t.after(()=>queue.shutdown());
  assert.equal(queue.add('first','test',undefined,undefined,'codex-plus'),undefined);
  info.status='failed';
  Object.assign(native,{phase:'unavailable',paused:true,queued:1});
  queue.onWorker(info);
  assert.equal(queue.state().tasks[0].status,'running');
  native.phase='connected';
  native.lastOutcome='done';
  info.status='done';
  queue.onWorker(info);
  assert.equal(queue.state().tasks[0].status,'running');
  Object.assign(native,{paused:false,queued:0});
  info.status='working';
  queue.onWorker(info);
  info.status='done';
  queue.onWorker(info);
  assert.equal(queue.state().tasks[0].outcome,'done');
});

test('a native queue reserves the employee before launch and never repeats a partly completed handoff',t=>{
  const {data,events,info,native}=setup(t);
  const file=path.join(data,'queue.json');
  let original='',calls=0;
  const workers:QueueWorkers={defaultProvider:'codex-plus',list:()=>calls?[info]:[],deskOccupied:()=>false,
    spawn(...args) {
      original=readFileSync(file,'utf8');
      const [job]=JSON.parse(original).tasks;
      assert.ok(job.workerId && job.status==='running');
      assert.match(job.workerId,/^[a-f0-9]{12}$/);
      assert.equal(job.workerId,args[13]);
      info.id=job.workerId;
      calls++;
      return info;
    },kill:async()=>({})};
  let q=new TaskQueue(data,workers,false,events);
  t.after(()=>q.shutdown());
  assert.equal(q.add('single delivery','test'),undefined);
  q.shutdown();
  writeFileSync(file,original);
  native.phase='connecting';
  info.status='offline';
  q=new TaskQueue(data,workers,false,events);
  q.pump();
  assert.equal(q.state().tasks[0].workerId,info.id);
  assert.equal(q.state().tasks[0].workerName,info.name);
  assert.equal(q.state().tasks[0].status,'running');
  assert.equal(calls,1);
  q.shutdown();
  writeFileSync(file,original);
  workers.list=()=>[];
  q=new TaskQueue(data,workers,false,events);
  q.pump();
  assert.equal(q.state().tasks[0].outcome,'exited');
  assert.equal(calls,1);
});

test('a native queue cannot launch when either initial save or worker reservation fails',t=>{
  const {data,events,info}=setup(t);
  let calls=0;
  const workers:QueueWorkers={defaultProvider:'codex-plus',list:()=>[],deskOccupied:()=>false,
    spawn(){calls++;return info;},kill:async()=>({})};
  const queue=new TaskQueue(data,workers,false,events);
  t.after(()=>queue.shutdown());
  const good=path.join(data,'queue.json');
  const fail=path.join(data,'missing','queue.json');
  const point=(statePath:string)=>Object.assign(queue,{statePath});
  point(fail);
  assert.match(queue.add('not saved','test')!,/save the task queue/);
  assert.equal(calls,0);
  assert.equal(queue.state().tasks.length,0);
  point(good);
  queue.setLimit(0);
  assert.equal(queue.add('queued','test'),undefined);
  point(fail);
  queue.setLimit(1);
  assert.equal(calls,0);
  assert.equal(queue.state().tasks[0].status,'queued');
  assert.equal(queue.state().tasks[0].workerId,undefined);
  point(good);
  queue.pump();
  assert.equal(calls,1);
  assert.equal(queue.state().tasks[0].status,'running');
});

test('release intent is committed before unsubscribe and a failed disk save keeps the desk connected',async t=>{
  const {desk,native,rpc,file,ctx,info,worker,restore,work}=setup(t);
  native.cwd=work;
  await desk.start('test');
  await tick();
  assert.equal(info.status,'working');
  rpc.finish();
  assert.equal(info.status,'done');
  ctx.persist=()=>false;
  await assert.rejects(desk.command({worker:info.id,action:'release'}),/storage/);
  assert.equal(native.changing,false);
  assert.equal(native.phase,'connected');
  assert.equal(rpc.calls('thread/unsubscribe').length,0);
  ctx.persist=()=>saveWorkers(file,[worker],false);
  let committed=false;
  rpc.intercept=m=>{
    if(m==='thread/unsubscribe') committed=restore().get(info.id)?.info.native?.phase==='released';
    return undefined;
  };
  await desk.command({worker:info.id,action:'release'});
  assert.ok(committed);
  assert.equal(restore().get(info.id)?.info.native?.phase,'released');
  assert.equal(restore().get(info.id)?.info.sessionId,rpc.id);
});

test('restart does not reattach an occupied or previously rejected session; only safe problem codes persist', t=>{
  const {native,worker,info,restore,file}=setup(t);
  for (const problem of ['occupied','missing','permission','private details']) {
    Object.assign(native,{phase:'unavailable',problem,permission:'full'});
    info.status='failed';
    info.sessionId=randomUUID();
    assert.equal(saveWorkers(file,[worker],true),true);
    const restored=restore().get(info.id)!.info;
    assert.equal(restored.native?.phase,'unavailable');
    assert.equal(restored.status,'failed');
    assert.equal(restored.native?.permission,'read-only');
    assert.equal(restored.native?.problem,problem==='private details'?'connection':problem);
    assert.equal(restored.sessionId,info.sessionId);
    assert.doesNotMatch(readFileSync(file,'utf8'),/private details/);
  }
});

test('queue storage failures are visible, survive same-process edits and prevent dispatch until durable',t=>{
  const {data,events}=setup(t);
  const workers:QueueWorkers={defaultProvider:'codex-plus',list:()=>[],deskOccupied:()=>false,
    spawn(){throw new Error('must not send')},kill:async()=>({})};
  const q=new TaskQueue(data,workers,false,events);
  t.after(()=>q.shutdown());
  const good=path.join(data,'queue.json');
  q.setLimit(0);
  q.add('one','test');q.add('two','test');
  const first=q.state().tasks[0];
  Object.assign(q,{statePath:path.join(data,'missing','queue.json')});
  q.move(first.id,1);
  assert.ok(q.state().storagePending);
  q.remove(first.id);
  assert.deepEqual(q.state().tasks.map(r=>r.prompt),['two']);
  q.setLimit(1);
  assert.equal(q.state().tasks[0].status,'queued');
  assert.ok(q.state().storagePending);
  q.setLimit(0);
  Object.assign(q,{statePath:good});
  q.pump();
  assert.equal(q.state().storagePending,undefined);
  assert.deepEqual(JSON.parse(readFileSync(good,'utf8')).tasks.map((r:{prompt:string})=>r.prompt),['two']);
});
