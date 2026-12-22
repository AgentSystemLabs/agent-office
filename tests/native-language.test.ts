import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDER_META } from '../src/shared/providers.js';
import { PROMPTS, PROMPT_GROUPS } from '../src/shared/prompts.js';
import { MEETING_PATTERNS as original } from '../src/shared/meetings.js';
import type { WorkerInfo, Meeting } from '../src/shared/protocol.js';

// This test process has a browser-like language preference only. No other file sees this mock.
const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
Object.defineProperty(globalThis,'document',{configurable:true,value:{}});
after(()=>{ if (previous) Object.defineProperty(globalThis,'document',previous); else Reflect.deleteProperty(globalThis,'document'); });
const {zh,ui,t}=await import('../src/client/ui/language.js');
const {notice}=await import('../src/client/ui/notices.js');
const {activityText,placeLabel,alertText}=await import('../src/client/ui/work-labels.js');
const {problem,phaseLabel,modeName}=await import('../src/client/ui/native/api.js');
const meeting=await import('../src/client/ui/meeting-labels.js');
const han=/\p{Script=Han}/u;

test('Traditional Chinese is the default and authored text is translated without scanning user data',()=>{
  assert.equal(zh(),true);
  assert.equal(t('  Save  '),'  儲存  ');
  assert.equal(t('workers.json'),'workers.json');
  assert.equal(placeLabel('Desk 23'),'辦公桌 23');
  assert.equal(placeLabel('C:\\Project\\Desk 3'),'C:\\Project\\Desk 3');
  for(const input of ['Save','Waiting for approval','{0} {1} $&','<b>Close</b>',' C:\\Work\\Save \n/model gpt-a/b ']){
    const w={status:'needs_input',activity:input,native:{permission:'inherit'}} as WorkerInfo;
    assert.equal(activityText(w),input);
    assert.equal(alertText(w),input);
    assert.ok(uiSays(input).includes(input));
  }
  function uiSays(input:string){return ui`🤝 Calling the ${input} meeting: the workers are heading for the meeting room`;}
  const marked={activity:'Waiting for approval',native:{permission:'inherit',activityCode:'Waiting for approval'}} as WorkerInfo;
  assert.equal(activityText(marked),'等待您的授權');
});

test('notification placeholders preserve names, commands, IDs, dollar signs and braces exactly once',()=>{
  const name='Save {1} $&';
  const worker='Cancel {0} $1';
  assert.equal(notice(name+' hired '+worker+' with a task'),name+' 已雇用 '+worker+' 並指派了工作');
  assert.equal(notice('📋 '+name+' · Task failed · /model Save'), '📋 '+name+' · 任務失敗 · /model Save');
  assert.equal(notice('abc-model:v2'),'abc-model:v2');
  assert.equal(notice('The office is at its limit of 2 workers on this machine — send one home before hiring another'),'此電腦的員工人數已達上限 2 名，請先解雇一名員工再雇用');
  assert.equal(notice('🤝 Save called a Debate meeting: “Close” (3 workers, 2 rounds at most)'), '🤝 Save 召開辯論會議「Close」（3 名員工，最多 2 輪）');
});

test('every prompt editor label, help line and variable explanation is localized without translating prompt templates',()=>{
  const copy=JSON.stringify(PROMPTS);
  const labels=[...Object.values(PROMPT_GROUPS),...Object.values(PROMPTS).flatMap(d=>[d.label,d.used,...Object.values(d.vars)])];
  const missed=[...new Set(labels.filter(s=>!han.test(t(s))))];
  assert.deepEqual(missed,[]);
  assert.equal(JSON.stringify(PROMPTS),copy);
});

test('all current permission and native error states have Chinese assistance',()=>{
  for(const mode of ['inherit','read-only','workspace','auto-review','full'] as const) assert.match(modeName(mode),han);
  for(const code of ['unsafe','profile','permission','occupied','missing','encrypted','login','model','uncertain','limit','cwd','expired','review','busy','timeout','native','closed','session','prompt','effort','sensitive','connection','idle','unsupported','disabled','admin','origin','turn']){
    assert.match(problem(code),han);
    assert.notEqual(problem(code),problem('protocol'),code);
  }
  assert.equal(phaseLabel({permission:'auto-review',phase:'connected',effective:{sandbox:'workspaceWrite',reviewer:'auto_review',approval:'on-request'}}),'工作區自主操作 · 按需求審核 · 自動審核');
});

test('meeting patterns and stages are localized, user-defined roles and output paths remain exact',()=>{
  const {MEETING_PATTERNS,MEETING_PATTERN_IDS,roleLabel,meetingStage,meetingSummary,fixedRounds,outputProblem}=meeting;
  for(const id of MEETING_PATTERN_IDS){
    const display=MEETING_PATTERNS[id],base=original[id];
    assert.notEqual(display.label,base.label);
    assert.match(display.blurb,han);
    assert.ok(display.roles.every(s=>han.test(s)));
    assert.equal(display.output('Save',8),base.output('Save',8));
    if(fixedRounds(display)) assert.match(fixedRounds(display)!.line,han);
    for(const role of ['Save','Engineer 1',base.roles[0],'安全檢查'])assert.equal(roleLabel(id,{role,deskId:'d'},0),role);
  }
  assert.equal(roleLabel('lead',{role:'Engineer 1',deskId:'d',defaultRole:true},1),'工程師 1');
  const m={pattern:'lead',round:2,rounds:3,turns:[{state:'working',doing:'doing their part'}],tokens:241,cost:0,costKnown:false,status:'done',output:'C:\\Save\\Office.md'} as Meeting;
  assert.equal(meetingStage(m),'第 2 輪，共 3 輪 · 正在執行分工');
  assert.ok(meetingSummary(m).includes(m.output));
  assert.match(outputProblem('../unsafe')!,han);
  assert.equal(outputProblem('docs/Save.md'),undefined);
});

test('all provider model hints, error messages and usage metadata have Chinese labels',()=>{
  const labels=Object.values(PROVIDER_META).flatMap(p=>[p.models?.hint,p.models?.unset,p.models?.invalid,p.usage.note,p.usage.waiting,p.unpicked,p.effortLabel]);
  assert.deepEqual(labels.filter(s=>s&&!han.test(t(s))),[]);
});

test('native turn outcomes notify once without an unanswered mark or private prompt on the lock screen',async()=>{
  const {noticeCopy,shouldNotify,waitingOnSomeone}=await import('../src/client/notify.js');
  for(const status of ['done','failed','cancelled','needs_input'] as const) {
    const w={name:'Save',native:{permission:'inherit'},status,prompt:'Private prompt',task:{name:'Private task',summary:'Private summary'},acked:status!=='needs_input'} as WorkerInfo;
    assert.equal(waitingOnSomeone(w),status==='needs_input');
    assert.equal(shouldNotify(w,undefined),false);
    assert.equal(shouldNotify(w,status),false);
    assert.equal(shouldNotify(w,'starting'),status==='needs_input');
    assert.ok(shouldNotify(w,'working'));
    const {title,body}=noticeCopy(w);
    assert.ok(title.includes('Save'));
    assert.match(title,han);
    assert.match(body,han);
    assert.doesNotMatch(title+body,/Private/);
  }
});

test('employee notification labels follow the current Traditional Chinese or Japanese name and job title',async()=>{
  const {noticeCopy}=await import('../src/client/notify.js');
  const worker={name:'林芷晴',jobTitle:'品質工程師',status:'needs_input',native:{permission:'inherit'}} as WorkerInfo;
  assert.ok(noticeCopy(worker).title.includes('林芷晴 · 品質工程師'));
  worker.name='佐藤 春香';
  worker.jobTitle='品質リード';
  assert.ok(noticeCopy(worker).title.includes('佐藤 春香 · 品質リード'));
});

test('review assistance labels origin, scope and risk without rewriting command, reason, paths or markup',async()=>{
  const {reviewFields}=await import('../src/client/ui/native/review-fields.js');
  const command='  /model C:\\Save\\Work <b>Save</b> $&  ';
  const dir='C:\\Demo\\A + B';
  const data={kind:'humanCommand',command,cwd:dir,reason:'Keep original',networkApprovalContext:{protocol:'https',host:'example.invalid'},
    additionalPermissions:{network:{enabled:true},fileSystem:{write:[dir],entries:[{access:'read',path:{type:'path',path:dir}}]}}};
  const req={kind:'command',key:'test',original:JSON.stringify({params:data}),allow:true} as const;
  const fields=reviewFields(req);
  assert.deepEqual(fields[0],['須親自審核的命令',command]);
  assert.ok(fields.every(([label])=>han.test(label)));
  assert.ok(fields.some(([label,value])=>label==='請求讀取'&& value===dir));
  assert.ok(fields.some(([label,value])=>label==='請求寫入'&& value===dir));
  assert.ok(fields.some(([label,value])=>label==='網路目的地'&& value==='example.invalid'));
  assert.ok(fields.some(([,value])=>value==='Keep original'));
  assert.deepEqual(reviewFields({...req,original:''}),[]);
  assert.deepEqual(reviewFields({...req,original:'not JSON'}),[]);
});
