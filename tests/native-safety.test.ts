import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { nativeModels, recordCompletion, withEvidence, checkSelection } from '../src/server/native/catalogue.js';
import { claim, history, safeDisplay, loaded, officeOwns, inspectSession } from '../src/server/native/history.js';
import { effective, hookStatus, permissionArgs, requirePolicy, validateChoice } from '../src/server/native/permissions.js';
import { describeError, OfficeError, proxyEnv } from '../src/server/native/rpc.js';
import { Reviews } from '../src/server/native/reviews.js';
import { printable, turnStatus } from '../src/server/native/events.js';
import { dispatch } from '../src/server/ws/dispatch.js';
import { FixtureRpc, list, model, other, policy } from './support/native-fixture.js';

test('catalogue filters malformed and hidden models, joins pages and preserves per-model effort order', async () => {
  const rpc = new FixtureRpc();
  rpc.intercept = (method, params) => method !== 'model/list' ? undefined : params.cursor ? {
    data: [list()[1], {id:'unsupported', supportedReasoningEfforts:['unknown']}, {model:'bad id'}]
  } : {data: [list()[0],{...list()[1],hidden:true},{id:model,supportedReasoningEfforts:['medium']}], nextCursor:'page2'};
  const items = await nativeModels(rpc,'codex-plus');
  assert.deepEqual(items.map(m => [m.id,m.source,m.efforts,m.completed]),[
    [model,'native',['low','high'],undefined],[other,'native',['medium','ultra'],undefined],['unsupported','native',[],undefined]
  ]);
  assert.equal(items[0].isDefault,true);
  assert.equal(rpc.calls('model/list')[0].modelProvider,'openai');
  assert.equal(rpc.calls('model/list')[1].cursor,'page2');
  await checkSelection(rpc,'codex-plus','manual-id');
  await assert.rejects(checkSelection(rpc,'codex-plus','manual-id','medium'),/effort/);
  await assert.rejects(checkSelection(rpc,'codex-plus',model,'medium'),/effort/);
  await assert.rejects(checkSelection(rpc,'codex-plus',undefined,'low'),/effort/);
  await assert.rejects(checkSelection(rpc,'codex-plus','--flags'),/model/);
  await checkSelection(rpc,'codex-plus',other,'ultra');
});

test('catalogue suggestions are never evidence and real evidence is scoped to its profile',async ()=>{
  const evidence = 'test-observed-'+randomUUID();
  const suggestion = [{id:evidence,source:'cli' as const}];
  assert.equal(withEvidence('codex-plus',suggestion)[0].completed,undefined);
  recordCompletion('codex-fly',evidence,'medium');
  assert.equal(withEvidence('codex-plus',suggestion)[0].completed,undefined);
  assert.deepEqual(withEvidence('codex-fly',suggestion)[0].completed,['medium']);
  assert.equal(withEvidence('codex-fly',[])[0].source,'observed');
  assert.equal(Object.hasOwn(suggestion[0],'completed'),false);
  const rpc = new FixtureRpc();
  await nativeModels(rpc,'codex-fly');
  assert.equal(rpc.calls('model/list')[0].modelProvider,'proxy');
});

test('native commands and history are never carried across profile environments', () => {
  const a=proxyEnv('codex-plus'), b=proxyEnv('codex-fly');
  assert.notEqual(a.CODEX_HOME,b.CODEX_HOME);
  for (const e of [a,b]) {
    assert.deepEqual(Object.keys(e).filter(k=>k!=='CODEX_HOME' && /(?:APPROVAL|AGENT_OFFICE|TOKEN|SECRET|PASSWORD|KEY|FEIYU|PROXY|OPENAI|CODEX)/i.test(k)),[]);
  }
});

test('permission mapping checks the actual sandbox, reviewer, approval strategy and full consent',async ()=>{
  const rpc = new FixtureRpc();
  assert.deepEqual(await permissionArgs(rpc,'codex-plus','inherit'),{});
  await assert.rejects(permissionArgs(rpc,'codex-plus','full',false),/permission/);
  assert.equal(rpc.requests.length,0);
  const full = effective(policy(':danger-full-access'));
  for(const mode of ['inherit','read-only','workspace','auto-review','full'] as const)
    assert.throws(()=>requirePolicy(full,mode,false),/unsafe/);
  requirePolicy(full,'full',true);
  assert.throws(()=>requirePolicy({...full,sandbox:'externalSandbox'},'full',true),/unsafe/);
  requirePolicy(effective(policy(':workspace','auto_review')),'auto-review',false);
  requirePolicy(effective(policy(':read-only')),'read-only',false);
  assert.throws(()=>requirePolicy(effective(policy(':workspace')),'auto-review',false),/permission/);
  assert.throws(()=>requirePolicy(effective(policy(':workspace','auto_review')),'workspace',false),/permission/);
  assert.throws(()=>requirePolicy({...effective(policy(':workspace')),approval:'never'},'workspace',false),/permission/);
  assert.throws(()=>effective({sandbox:{type:'unknown'}}),/permission/);
  const restricted = effective(policy(':workspace'));
  assert.throws(()=>requirePolicy({...restricted,network:true},'workspace',false),/permission/);
  assert.throws(()=>requirePolicy({...restricted,writableRoots:['unrequested']},'workspace',false),/permission/);
  assert.throws(()=>requirePolicy({...restricted,profile:':unexpected'},'workspace',false),/permission/);
  assert.throws(()=>effective({...policy(),sandbox:{type:'readOnly',writableRoots:[false]}}),/permission/);
});

test('local native actions require administrator status, even after account demotion', t=>{
  const old=[process.env.AGENT_OFFICE_LOCAL_ONLY,process.env.AGENT_OFFICE_CODEX_NATIVE];
  process.env.AGENT_OFFICE_LOCAL_ONLY=process.env.AGENT_OFFICE_CODEX_NATIVE='1';
  t.after(()=>['AGENT_OFFICE_LOCAL_ONLY','AGENT_OFFICE_CODEX_NATIVE'].forEach((k,i)=>{
    if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];
  }));
  let refused=0;
  const ctx={stillIn:()=>true,meOf:()=>({admin:false}),warn:()=>{refused++}};
  const commands=['worker.resume','worker.kill','worker.attach','worker.spawn','worker.prompt','worker.rebuild','station.prompt','queue.add','queue.retry','queue.limit','term.input','term.resize'];
  for(const action of commands) dispatch(ctx as never,{admin:true} as never,{t:action} as never);
  assert.equal(refused,commands.length);
  assert.match(validateChoice('codex-plus',{permission:'full'})!,/Confirm/);
  assert.match(validateChoice('codex-plus',{permission:'inherit',sessionId:'invalid'})!,/session/);
  assert.match(validateChoice('codex-plus',{permission:'inherit',sessionId:randomUUID()},true)!,/worktree/);
  assert.equal(validateChoice('codex-plus',{permission:'read-only'}),undefined);
  assert.match(validateChoice('claude',{permission:'read-only'})!,/unavailable/);
});

test('hook metadata shows safe counts only, including changes, with no trust operation',async ()=>{
  const rpc=new FixtureRpc();
  rpc.intercept=()=>({data:[{hooks:[
    {enabled:true,source:'project',trustStatus:'modified',command:'private body',sourcePath:'private path'},
    {enabled:true,source:'plugin',trustStatus:'untrusted'}, {enabled:true,source:'system',trustStatus:'managed'},
    {enabled:false,source:'plugin',trustStatus:'untrusted'}, {enabled:true,source:'__proto__',trustStatus:'trusted'}
  ]}]});
  assert.deepEqual(await hookStatus(rpc,rpc.id),{total:5,disabled:1,review:2,modified:1,sources:{project:1,plugin:2,system:1,unknown:1}});
  assert.deepEqual(rpc.requests.map(x=>x.method),['hooks/list']);
});

test('history exposes index metadata without preview, rollout, children or mixed providers',async ()=>{
  const rpc=new FixtureRpc();
  rpc.cwd=process.cwd();
  const occupied=randomUUID(), second=randomUUID();
  rpc.intercept=(method,p)=>{
    if (method==='thread/loaded/list') return p.cursor?{data:[occupied]}:{data:[],nextCursor:'two'};
    if (method==='thread/list')return {data:[
      {...rpc.thread(),preview:'do not expose',path:'private rollout',name:'Save',model},
      {...rpc.thread(),id:second,parentThreadId:rpc.id},
      {...rpc.thread(),id:second,attachedToThreadId:rpc.id},
      {...rpc.thread(),id:second,modelProvider:'proxy'},
      {...rpc.thread(),id:second,ephemeral:true},
      {...rpc.thread(),id:occupied},
    ],nextCursor:'more'};
  };
  const response=await history(rpc,'codex-plus');
  assert.deepEqual(response.items.map(x=>[x.id,x.occupied]),[[rpc.id,false],[occupied,true]]);
  assert.equal(response.items[0].title,'Save');
  assert.doesNotMatch(JSON.stringify(response),/do not expose|private rollout/);
  assert.equal(response.next,'more');
  assert.equal(rpc.calls('thread/list')[0].useStateDbOnly,true);
  await assert.rejects(inspectSession(rpc,'codex-plus',occupied),/occupied/);
  await assert.rejects(inspectSession(rpc,'codex-fly',rpc.id),/missing/);
  rpc.intercept=()=>({data:[],nextCursor:'same'});
  await assert.rejects(loaded(rpc),/protocol/);
});

test('two offices cannot reserve one session; release is idempotent',async ()=>{
  const id=randomUUID();
  const release=await claim(id);
  try {
    assert.equal(officeOwns(id.toUpperCase()),true);
    await assert.rejects(claim(id.toUpperCase()),/occupied/);
  } finally {release();release()}
  assert.equal(officeOwns(id),false);
  const releaseAgain=await claim(id);
  releaseAgain();
  await assert.rejects(claim('not-a-session'),/session/);
});

test('unsafe original content is hidden and never eligible for approval',()=>{
  const reviews=new Reviews(), rpc=new FixtureRpc();
  for(const command of ['A'.repeat(51000),'cmd\u202econtrol','echo PASSWORD=EXAMPLE_ONLY']) {
    reviews.add('item/commandExecution/requestApproval',1,{command});
    const current=reviews.list()[0];
    assert.equal(current.allow,false);
    assert.equal(current.original,'');
    assert.throws(()=>reviews.reply(rpc,{worker:'a',key:current.key,action:'review',decision:'accept'}),/review/);
    reviews.reply(rpc,{worker:'a',key:current.key,action:'review',decision:'decline'});
  }
  assert.equal(rpc.answers.every(a=>a.result?.decision==='decline'),true);
  assert.equal(reviews.add('unsupported/method',1,{}),false);
  assert.doesNotMatch(printable('abc\x1b[31m\u2067test'),/[\x1b\u2067]/);
});

test('command approvals can only respond once and cannot become saved policies',()=>{
  const reviews=new Reviews(), rpc=new FixtureRpc();
  reviews.add('item/commandExecution/requestApproval',23,{command:'echo Save',availableDecisions:['accept','acceptForSession','decline'],proposedExecpolicyAmendment:['echo']});
  const r=reviews.list()[0];
  assert.equal(r.allow,true);
  assert.equal(JSON.parse(r.original).params.command,'echo Save');
  const accept={worker:'a',key:r.key,action:'review',decision:'accept'} as const;
  assert.throws(()=>reviews.reply(rpc,{...accept,decision:'acceptForSession'} as never),/expired/);
  reviews.reply(rpc,accept);
  assert.deepEqual(rpc.answers,[{id:23,result:{decision:'accept'}}]);
  assert.throws(()=>reviews.reply(rpc,accept),/expired/);
  reviews.add('item/commandExecution/requestApproval',24,{command:'echo test',availableDecisions:['cancel']});
  const cancel=reviews.list()[0];
  assert.equal(cancel.allow,false);
  assert.equal(cancel.declineEndsTurn,true);
  reviews.reply(rpc,{...accept,key:cancel.key,decision:'decline'});
  assert.equal(rpc.answers[1].result?.decision,'cancel');
});

test('file approval requires a safe nonempty preview and no lasting root grant',()=>{
  const reviews=new Reviews();
  const kind='item/fileChange/requestApproval';
  reviews.add(kind,1,{itemId:'not-seen'});
  assert.equal(reviews.list()[0].allow,false);
  reviews.clear();
  const item={type:'fileChange',id:'patch',changes:[{path:'demo.txt',diff:'@@\n-old\n+new'}]};
  reviews.preview(item);
  reviews.add(kind,2,{itemId:'patch',grantRoot:'additional'});
  assert.equal(reviews.list()[0].allow,false);
  reviews.add(kind,3,{itemId:'patch'});
  assert.equal(reviews.list()[1].allow,true);
  assert.deepEqual(JSON.parse(reviews.list()[1].changes!),item.changes);
  reviews.clear();
  reviews.add(kind,4,{itemId:'patch'});
  assert.equal(reviews.list()[0].allow,false);
});

test('permission grants cannot add arbitrary browser-supplied permissions or exceed this turn',()=>{
  const reviews=new Reviews(), rpc=new FixtureRpc();
  const permissions={network:{enabled:true},fileSystem:null};
  reviews.add('item/permissions/requestApproval',4,{permissions});
  const key=reviews.list()[0].key;
  reviews.reply(rpc,{worker:'a',key,action:'review',decision:'accept',scope:'session',permissions:{}} as never);
  assert.deepEqual(rpc.answers[0].result,{permissions,scope:'turn'});
  reviews.add('item/permissions/requestApproval',5,{permissions:{unknown:true}});
  assert.equal(reviews.list()[0].allow,false);
  reviews.reply(rpc,{worker:'a',key:reviews.list()[0].key,action:'review',decision:'decline'});
  assert.deepEqual(rpc.answers[1].result,{permissions:{},scope:'turn'});
});

test('structured questions keep option IDs and protect secret questions, answers and prototype keys',()=>{
  const reviews=new Reviews(), rpc=new FixtureRpc();
  const kind='item/tool/requestUserInput';
  reviews.add(kind,1,{questions:[{id:'secret',question:'hidden',isSecret:true}]});
  assert.equal(reviews.list()[0].original,'');
  assert.equal(reviews.list()[0].questions,undefined);
  reviews.clear();
  reviews.add(kind,2,{questions:[{id:'__proto__',question:'Pick one',options:[{label:'Save'}]}]});
  const reply={worker:'a',key:reviews.list()[0].key,action:'review',decision:'answer'} as const;
  assert.throws(()=>reviews.reply(rpc,{...reply,answers:{['__proto__']:'invalid'}}),/review/);
  reviews.reply(rpc,{...reply,answers:{['__proto__']:'Save'}});
  assert.equal(Object.getPrototypeOf(rpc.answers[0].result?.answers),null);
  assert.deepEqual(rpc.answers[0].result?.answers['__proto__'],{answers:['Save']});
});

test('RPC messages reduce to stable error codes and terminal outcomes only',()=>{
  for(const [message,code] of [['invalid_encrypted_content','encrypted'],['rate limit 429','limit'],['not logged in','login'],['session in use by a different app','occupied'],['unexpected detail','connection']])
    assert.equal(describeError({message}),code);
  assert.equal(describeError(new OfficeError('permission')),'permission');
  assert.deepEqual(['completed','failed','interrupted','inProgress'].map(turnStatus),['done','failed','cancelled',undefined]);
});

test('a rotating loaded-thread cursor cannot hang the picker or reservation', async()=>{
  const rpc=new FixtureRpc();
  rpc.intercept=(m,p)=>m==='thread/loaded/list'?{data:[],nextCursor:p.cursor==='a'?'b':'a'}:undefined;
  await assert.rejects(loaded(rpc),/protocol/);
  assert.equal(rpc.calls('thread/loaded/list').length,3);
});

test('Plus usage shows only explicit native eligibility, no personal identifiers or credit data',async()=>{
  const {readQuota}=await import('../src/server/native/quota.js');
  const rpc=new FixtureRpc();
  let allowed:boolean|null=false;
  rpc.intercept=m=>m==='account/rateLimits/read'?{
    ordinaryUsageAllowed:allowed,
    accountId:'private-example',rateLimitUpsell:{message:'private-example'},
    rateLimitsByLimitId:{codex:{primary:{usedPercent:100,resetsAt:7,windowDurationMins:300},secondary:{usedPercent:22,resetsAt:12345,windowDurationMins:10080},
      credits:{balance:123},other:'private-example'}},
  }:undefined;
  const first=await readQuota(rpc);
  assert.equal(first.allowed,false);
  assert.deepEqual(first.windows,[{used:100,reset:7000,minutes:300},{used:22,reset:12345000,minutes:10080}]);
  assert.doesNotMatch(JSON.stringify(first),/private-example|credits|balance|accountId/);
  allowed=null;
  assert.equal((await readQuota(rpc)).allowed,undefined);
  allowed=true;
  assert.equal((await readQuota(rpc)).allowed,true);
  rpc.intercept=()=>({rateLimits:{primary:{usedPercent:'5'},secondary:{usedPercent:122}}});
  assert.deepEqual((await readQuota(rpc)).windows,[]);
});

test('native terminal resume can only be constructed with a UUID, local transport and explicit review',async()=>{
  const {resumeArgs}=await import('../src/server/native/transfer.js');
  const id=randomUUID(),folder='C:\\Projects\\Sample Project';
  assert.throws(()=>resumeArgs('invalid',folder),/session/);
  const args=resumeArgs(id,folder);
  assert.equal(args.at(-1),id);
  assert.ok(args.includes('unix://') && args.includes('read-only') && args.includes('on-request'));
  assert.ok(!args.some(x=>/bypass|never|approve-for-me|allow-all/i.test(x)));
});

test('auth headers and quoted credential assignments cannot leave values in reviews or terminal output',()=>{
  const marker = 'EXAMPLE_ONLY';
  for (const text of ['Authorization: Bearer '+marker, 'Authorization: Basic '+marker, 'exampleApiKey="'+marker+'"', 'X-API-Key: '+marker, 'AUTH_TOKEN='+marker]) {
    assert.equal(safeDisplay(text).includes(marker),false);
    const reviews = new Reviews();
    reviews.add('item/commandExecution/requestApproval',1,{command:'echo '+text});
    assert.equal(reviews.list()[0].original,'');
    assert.equal(reviews.list()[0].allow,false);
  }
  const original='Save /model A+B · C:\\Demo\\Release · 查詢 API_KEY 的名稱';
  assert.equal(safeDisplay(original),original);
});
