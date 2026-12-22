/** Opt-in, billable acceptance test. Creates new native conversations in an empty test project.
 * Never opens existing conversations or grants a permission. Only non-sensitive assertions are printed. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { WorkerManager, type WorkerEvents } from '../../src/server/workers.js';
import { Ledger } from '../../src/server/usage.js';
import { nativeModels, supportedModes } from '../../src/server/native/catalogue.js';
import { history } from '../../src/server/native/history.js';
import { withNative } from '../../src/server/native/rpc.js';
import type { WorkerInfo } from '../../src/shared/protocol.js';
import type { CodexEnvironment } from '../../src/shared/providers.js';

const scope = process.argv[2];
const folder = process.argv[3];
if (!['fly','both','plus'].includes(scope) || !folder || !path.isAbsolute(folder) || process.env.AGENT_OFFICE_LIVE_TEST !== '1') {
  throw new Error('需明確啟用實測並指定全新空白測試目錄');
}
for (const name of Object.keys(process.env)) if (/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(name)) delete process.env[name];
Object.assign(process.env, { AGENT_OFFICE_LOCAL_ONLY: '1', AGENT_OFFICE_CODEX_NATIVE: '1' });
const data = path.join(folder, '.agent-office');
mkdirSync(folder);
mkdirSync(data);
const providers: CodexEnvironment[] = scope === 'both' ? ['codex-plus', 'codex-fly'] : [scope === 'plus' ? 'codex-plus' : 'codex-fly'];
const output = new Map<string, string>();
const states = new Map<string, string>();
let peak = 0;
const events: WorkerEvents = {
  update(w) {
    const state = [w.status,w.model,w.effort,w.native?.phase,w.native?.effective?.sandbox,w.native?.problem].filter(Boolean).join(' ');
    if (states.get(w.id) !== state) console.log(w.provider, w.deskId, state);
    states.set(w.id, state);
    peak = Math.max(peak, [...states.values()].filter(s => s.startsWith('working ')).length);
  },
  remove(id) { states.delete(id); },
  data(id, data) { output.set(id, (output.get(id) ?? '') + data); },
  screen() {},
  toast(_text, level) { console.log('通知',level); },
};
const open = () => new WorkerManager(folder, data, process.execPath, [], { url:'http://127.0.0.1:1', token:'' }, events,
  new Ledger(data, { pauseHiring: false }, () => {}, () => {}));
let office = open();
const wait = async (ok: () => boolean, msg: string, duration = 30000) => {
  for (let limit = Date.now()+duration; Date.now() < limit; ) { if (ok()) return; await delay(100); }
  throw new Error(msg);
};
const workers: WorkerInfo[] = [];
const ask = (code: string) => '辦公室連線驗收。請勿呼叫工具、執行命令、開啟檔案或委派工作。只回答 ' + code;
try {
  for (const provider of providers) {
    const models = await withNative(provider, async client => {
      console.log('權限選項', (await supportedModes(client, provider)).modes.join(','));
      return (await nativeModels(client, provider)).filter(x => x.efforts?.includes('low') && x.efforts.includes('medium'));
    });
    assert.ok(models.length >= 2);
    console.log(provider, '原生目錄候選數', models.length);
    for (let i=0;i<2;i++) {
      const row = office.spawn('desk-' + (workers.length+1), '驗收', undefined, false, 'agent', provider, models[0].id, 'low', undefined, undefined, [], undefined, {permission:'read-only'});
      assert.ok(typeof row === 'object');
      workers.push(row);
      office.attach(row.id, 'test', '驗收');
    }
    await wait(() => workers.every(w => ['idle','failed'].includes(w.status)), '啟動逾時');
    assert.ok(workers.every(w => w.status === 'idle' && w.native?.effective?.sandbox === 'readOnly'));
    const latest = workers.at(-1)!;
    const desk = office.nativeDesk(latest.id)!;
    await desk.command({action:'settings', worker:latest.id, model:models[1].id, effort:'medium', permission:'workspace'});
    assert.ok(latest.native?.effective?.sandbox === 'workspaceWrite' && latest.model === models[1].id && latest.effort === 'medium');
    await desk.command({action:'settings', worker:latest.id, model:models[1].id, effort:'low', permission:'auto-review'});
    assert.ok(latest.native?.effective?.reviewer === 'auto_review');
    await desk.command({action:'settings', worker:latest.id, model:models[1].id, effort:'low', permission:'inherit'});
    assert.ok(latest.native?.effective?.sandbox !== 'dangerFullAccess');
    await desk.command({action:'settings', worker:latest.id, model:models[1].id, effort:'low', permission:'read-only'});
    assert.ok(latest.native?.effective?.sandbox === 'readOnly');
    console.log(provider, '模型、強度與四種權限已經原生回報');
  }
  assert.equal(new Set(workers.map(w => w.sessionId)).size, workers.length);
  for (const w of workers) {
    const err = office.prompt(w.id, ask('OK_' + w.deskId), '測試');
    assert.equal(err, undefined);
  }
  await wait(() => workers.every(w => ['done','failed','needs_input','cancelled'].includes(w.status)), '對話逾時', 90000);
  await delay(350);
  console.log('同時工作峰值', peak, '已完成', workers.filter(w=>w.status==='done').length);
  assert.equal(peak, workers.length);
  for (const w of workers) {
    assert.equal(w.status, 'done');
    assert.ok(w.native?.confirmed);
    assert.ok((output.get(w.id) ?? '').split(/\r?\n/).some(line => line.trim() === 'OK_' + w.deskId), '回覆未吻合');
    assert.equal(w.native?.pending, 0);
    assert.equal(w.activity, undefined);
    assert.equal(w.waitingSince, undefined);
    assert.ok(w.task);
  }
  // Exercise real follow-up turns on an already persisted thread. No claim or steering of a
  // thread that was not created by this exact test, and no real request for file access.
  for (const provider of providers) {
    const second=workers.find(x=>x.provider===provider)!;
    const id=second.sessionId;
    const desk=office.nativeDesk(second.id)!;
    const target=workers.find(x=>x.provider===provider && x!==second)!;
    await desk.command({action:'settings',worker:second.id,permission:'read-only',model:target.model,effort:'medium'});
    assert.equal(second.model,target.model);
    assert.equal(second.effort,'medium');
    assert.ok(!second.native?.confirmed);
    const expected='FOLLOW_'+second.deskId;
    assert.equal(office.prompt(second.id,ask(expected),'測試'),undefined);
    await wait(()=>second.status==='working'||second.status==='failed'||!!second.native?.confirmed,'接續指令逾時');
    await wait(()=>second.status==='done'||second.status==='failed'||second.status==='needs_input','第二回合逾時',90000);
    await delay(150);
    assert.equal(second.status,'done');
    assert.equal(second.sessionId,id);
    assert.ok(second.native?.confirmed && !second.native.pending);
    assert.ok((output.get(second.id) ?? '').split(/\r?\n/).some(line=>line.trim()===expected),'接續回覆未吻合');
    console.log(provider, '同一會話切換模型、推理強度及第二回合真實回覆通過');
  }
  const w = workers[0];
  const provider = w.provider as CodexEnvironment;
  const id = w.sessionId!;
  const busy = office.spawn('desk-8','驗收',undefined,false,'agent',provider,undefined,undefined,undefined,undefined,[],undefined,{permission:'read-only',sessionId:id});
  assert.equal(typeof busy, 'string');
  await office.nativeDesk(w.id)!.command({action:'release',worker:w.id});
  assert.equal(w.status,'offline');
  let result = false;
  for(let retry=0;retry<12;retry++) {
    const item = await withNative(provider, async rpc => (await history(rpc,provider)).items.find(t => t.id===id));
    if(item && !item.occupied){ result=true; break; }
    await delay(500);
  }
  assert.ok(result,'未交還');
  await office.kill(w.id);
  const resumed = office.spawn('desk-1','驗收',undefined,false,'agent',provider,undefined,undefined,undefined,undefined,[],undefined,{permission:'read-only',sessionId:id});
  assert.ok(typeof resumed === 'object');
  await wait(()=>resumed.status==='done'||resumed.status==='failed','重新匯入逾時');
  assert.ok(resumed.status==='done' && resumed.sessionId===id);
  console.log('占用防護、交還、解雇、歷史匯入通過');
  office.shutdown();
  await delay(1400);
  office = open();
  await office.start();
  await wait(()=>office.list().every(w=>['done','failed'].includes(w.status)),'重啟逾時');
  assert.equal(office.list().length,workers.length);
  assert.ok(office.list().every(x=> x.status==='done' && x.native?.effective?.sandbox==='readOnly' && x.sessionId));
  console.log('重啟後恢復員工、會話與狀態通過');
} catch (err) {
  console.error('驗收失敗', err instanceof Error ? err.name : 'Error', (err as Error).stack?.split('\n').find(s=>s.includes('verify-native-office.ts'))?.match(/\.ts:\d+:\d+/)?.[0]);
  process.exitCode = 1;
} finally {
  office.shutdown();
}
