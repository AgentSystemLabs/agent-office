/** Interactive Windows CLI menu checks. No session ID, permission grant or service stop.
 * AGENT_OFFICE_LIVE_TEST=1 node --import tsx tests/support/verify-codex-tools.ts */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import * as pty from '../../src/server/local-pty.js';
import { proxyEnv, withNative } from '../../src/server/native/rpc.js';
import type { CodexEnvironment } from '../../src/shared/providers.js';

if (process.platform !== 'win32' || process.env.AGENT_OFFICE_LIVE_TEST !== '1')
  throw new Error('需在 Windows 以驗收參數執行。');
for (const key of Object.keys(process.env)) {
  if (/^(AGENT_OFFICE_|CODEX_|OPENAI_|GH_|GITHUB_|CLAUDE_|ANTHROPIC_)|TOKEN|SECRET|API_KEY/i.test(key)) delete process.env[key];
}
Object.assign(process.env, { AGENT_OFFICE_LOCAL_ONLY:'1', AGENT_OFFICE_CODEX_NATIVE:'1' });

async function menu(provider: CodexEnvironment, en: boolean, action: 'cancel' | 'running' | 'invalid') {
  const env=proxyEnv(provider);
  const p=pty.spawn(env.ComSpec,['/d','/c','Codex-Tools.cmd',...(en?['en']:[])],
    { name:'xterm-256color', cols:150, rows:46, env, cwd:process.cwd() });
  let recent='', exitCode: number | undefined;
  p.onExit(e=>exitCode=e.exitCode);
  p.onData(data=>recent=(recent+data).slice(-4096));
  const expect = async (zh:string,english:string) => {
    for (let until=Date.now()+10000;Date.now()<until;){
      if (recent.replace(/\x1b\[[\d?;]*[A-Za-z]/g,'').includes(en?english:zh)) { recent='';return; }
      if(exitCode!==undefined) break;
      await delay(50);
    }
    throw new Error('工具未到達預定畫面');
  };
  try {
    await expect('飛魚','Feiyu');
    p.write((provider==='codex-fly'?'2':'1')+'\r');
    await expect('啟動這個供應商的本機服務','Start this local service');
    if (action==='invalid') {
      p.write('1\r');
      await expect('UUID','UUID');
      p.write('invalid-id\r');
      await expect('會話 ID 格式有誤','Invalid session ID');
      await delay(350);
      p.write(' ');
    } else {
      p.write('2\r');
      await expect('確認啟動','Type 1 to start');
      if (action==='cancel') p.write('\r');
      else {
        // Confirm only while a matching, existing daemon is connected.
        await withNative(provider, async () => {
          p.write('1\r');
          await expect('已連上原本的本機服務','Service is already running');
          p.write('\r');
        });
      }
    }
    for(let i=0;i<100 && exitCode===undefined;i++) await delay(65);
    assert.equal(exitCode, action==='invalid'?1:0);
  } finally { if(exitCode===undefined)p.kill(); }
}
for (const provider of ['codex-plus','codex-fly'] as const) {
  const en=provider==='codex-fly';
  await menu(provider,en,'cancel');
  await menu(provider,en,'invalid');
  await menu(provider,en,'running');
  console.log(provider,en?'英文':'繁中','操作選單、直接取消、無效 ID 及現有服務辨識通過。未重新啟動服務。');
}
