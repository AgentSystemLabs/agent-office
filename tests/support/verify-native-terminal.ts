/** Use a real ConPTY with only the fresh, read-only session created by verify-native-transfer.
 * Never send input in response to any native trust, login, approval or question screen. */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import * as pty from '../../src/server/local-pty.js';
import type { CodexEnvironment } from '../../src/shared/providers.js';
import { loaded, inspectSession } from '../../src/server/native/history.js';
import { proxyEnv, withNative } from '../../src/server/native/rpc.js';

export async function verifyTerminal(provider:CodexEnvironment, id:string, cwd:string, turn:string,
    probe:(id:string)=>Promise<number|null>, english=false) {
  if (process.platform!=='win32' || process.env.AGENT_OFFICE_LOCAL_ONLY!=='1') throw new Error('只支援隔離的 Windows 本機驗收');
  await withNative(provider,async rpc=>{
    const row=await inspectSession(rpc,provider,id);
    assert.equal(row.cwd,cwd);
    const env=proxyEnv(provider);
    const p=pty.spawn(env.ComSpec,['/d','/c','Codex-Tools.cmd',...(english?['en']:[])],
      {name:'xterm-256color',cols:150,rows:46,env,cwd:process.cwd()});
    let buf='',exited:number|undefined,native=false;
    p.onExit(e=>exited=e.exitCode);
    p.onData(d=>{
      buf=(buf+d).slice(-24576);
      if (native&&d.includes('\x1b[6n')) p.write('\x1b[1;1R');
    });
    async function marker(label:string) {
      for(let deadline=Date.now()+20000;Date.now()<deadline && exited===undefined;){
        if(buf.replace(/\x1b\[[\d?;]*[A-Za-z]/g,'').includes(label)){buf='';return}
        await delay(70);
      }
      throw new Error('原生終端機未到達指定畫面');
    }
    try {
      await marker(english?'Feiyu':'飛魚');
      p.write((provider==='codex-fly'?'2':'1')+'\r');
      await marker(english?'Start this local service':'啟動這個供應商的本機服務');
      p.write('1\r');
      await marker('UUID');
      native=true;
      p.write(id+'\r');
      await marker('HANDOFF_OK');
      assert.ok((await loaded(rpc)).has(id));
      assert.equal(await probe(id),2);
      // Only the documented /exit TUI shortcut. Avoid the batch shell Ctrl+C prompt on Windows.
      await delay(700);
      p.write('/exit'); await delay(300);
      if(exited===undefined)p.write('\r');
      const untilExit=Date.now();
      for(let n=0;n<180 && exited===undefined;n++)await delay(500);
      console.log('終端機與服務交還等候秒數',Math.round((Date.now()-untilExit)/1000));
      console.log('終端機程序退出',exited ?? '仍在執行');
      assert.equal(exited,0);
      assert.equal(await probe(id),0);
      const initial=Date.now();
      for(let n=0;n<170 && (await loaded(rpc)).has(id);n++)await delay(500);
      console.log('原生會話釋放等候毫秒',Date.now()-initial);
      assert.ok(!(await loaded(rpc)).has(id));
      const turns=await rpc.request('thread/turns/list',{threadId:id,limit:3,itemsView:'notLoaded'});
      assert.equal(turns.data.length,1);
      assert.equal(turns.data[0].id,turn);
      console.log(provider,'實際 .cmd 與原生 Codex 終端機接續、跨程序占用及退出釋放通過，未新增回合。');
    } finally {
      if(exited===undefined)p.kill();
    }
  });
}
