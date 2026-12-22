'use strict';
// Exercise a new *copy* of the Windows launcher. Never point it at the real office's data directory.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomBytes, scryptSync } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const check = (yes, label) => { if (!yes) throw new Error(label); };
const base = process.argv[2] || '';
check(process.platform === 'win32' && path.isAbsolute(base) && !fs.existsSync(base), '需要全新的 Windows 測試目錄');
const root = path.join(base, 'agent-office-dual-codex');
const data = path.join(base, 'agent-office-dual-codex-data', '.agent-office');
const here = path.resolve(__dirname, '../..');
const url = 'http://127.0.0.1:4611';
const env = { CI: '1' };
for (const k of ['PATH','PATHEXT','SystemRoot','SystemDrive','ProgramFiles','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','ComSpec','WINDIR'])
  if (process.env[k]) env[k] = process.env[k];
const live = new Set();
const secret = () => randomBytes(20).toString('hex');
const pw = secret();
const member = secret();
const salt = randomBytes(16);
const hash = text => scryptSync(text, salt, 32).toString('hex');
const config = JSON.stringify({ verifier: hash(pw), secret: secret(), salt: salt.toString('hex') });
const configFile = path.join(data,'config.json');
const workers = path.join(data,'workers.json');
function run(english = false, batch = false) {
  const args = batch ? ['/d','/c','Start-AgentOffice.cmd'] : ['bin/local-office.cjs'];
  if (english) args.push('en');
  const proc = spawn(batch ? env.ComSpec : process.execPath, args, { env, cwd: root, windowsHide:true, stdio:'pipe' });
  live.add(proc);
  const state = {proc, success:false, busy:false, port:false, broken:false, printed:false, invalid:false};
  proc.stdin.end('\r\n');
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      if (chunk.includes(english ? 'agent-office is open' : '本機辦公室已開啟')) state.success=true;
      if (chunk.includes(english ? 'folder is busy' : '此資料目錄已被使用')) state.busy=true;
      if (chunk.includes(english ? 'port 4611 unavailable' : '連接埠 4611 已被占用')) state.port=true;
      if (chunk.includes('workers.json')) state.broken=true;
      if (chunk.includes('config.json')) state.invalid=true;
      if (chunk.includes(pw) || chunk.includes(member) || /#key=|辦公室密碼：|verifier/.test(chunk)) state.printed=true;
    });
  }
  state.closed = once(proc,'close').then(([code]) => { live.delete(proc); return code; });
  return state;
}
async function expectStop(run, field) {
  const code = await Promise.race([run.closed, delay(9000, -1, {ref:false})]);
  check(code===1 && run[field] && !run.printed,'啟動保護失效 ' + field + ' ' + code);
}
async function start(english) {
  const app=run(english);
  for (let n=0;n<100 && live.has(app.proc) && !app.success;n++) await delay(100);
  check(app.success && !app.printed,'未能安全啟動');
  return app;
}
async function api(p, init) {
  return fetch(url+p, { ...init, redirect:'manual', signal:AbortSignal.timeout(7000) });
}
async function verify() {
  const port=net.createServer(c=>c.destroy());
  port.listen(4611,'127.0.0.1');
  await once(port,'listening');
  try {
    fs.mkdirSync(base);
    fs.mkdirSync(path.join(root,'bin'),{recursive:true});
    for(const file of ['bin/local-office.cjs','package.json','Start-AgentOffice.cmd','dist'])
      fs.cpSync(path.join(here,file),path.join(root,file),{recursive:true,errorOnExist:true,force:false});
    fs.symlinkSync(path.join(here,'node_modules'),path.join(root,'node_modules'),'junction');
    fs.mkdirSync(data,{recursive:true});
    fs.writeFileSync(configFile,config);
    fs.writeFileSync(path.join(data,'accounts.json'),JSON.stringify({accounts:[{id:'a'.repeat(12),role:'member',name:'Member',createdAt:1,createdBy:'test',hash:hash(member),salt:salt.toString('hex')}],invites:[]}));
    await expectStop(run(false,true),'port');
    check(!fs.existsSync(path.join(data,'floors.json')),'連接埠衝突時載入資料');
  } finally { await new Promise(r=>port.close(r)); }
  const login=(password,name)=>api('/api/login',{method:'POST',headers:{origin:url,'Content-Type':'application/json'},body:JSON.stringify({password,name})});
  for (const en of [false,true]) {
    const app=await start(en);
    check((await api('/login')).status===200,'登入頁無法使用');
    check((await api('/api/codex-office?action=reviews')).status===401,'未登入的請求未拒絕');
    check((await login(member,'Member')).status===403,'非管理員的請求未拒絕');
    const logged=await login(pw);
    check(logged.status===200,'隔離管理員無法登入');
    const cookie=logged.headers.get('set-cookie')?.split(';')[0];
    check(cookie && (await api('/api/codex-office?action=reviews',{headers:{cookie,origin:url}})).status===404,'管理員狀態有誤');
    check((await api('/api/codex-office?action=reviews',{headers:{cookie,origin:'https://example.invalid'}})).status===403,'非同源請求未拒絕');
    await expectStop(run(en,true),'busy');
    check((await api('/login')).status===200,'重複啟動干擾現有辦公室');
    app.proc.kill();
    await app.closed;
    check(!app.printed && fs.readFileSync(configFile,'utf8')===config,'啟動改寫設定或輸出私人資料');
  }
  fs.writeFileSync(workers,'[');
  await expectStop(run(),'broken');
  check(fs.readFileSync(workers,'utf8')==='[','異常員工檔被改寫');
  fs.writeFileSync(configFile,'{');
  await expectStop(run(),'invalid');
  check(fs.readFileSync(configFile,'utf8')==='{','異常設定被改寫');
  console.log('通過：正式啟動器副本、中文版與英文版、連接埠衝突、重複啟動、管理員及同源檢查、無敏感輸出、異常資料不覆寫。');
}
verify().catch(err=>{
  console.error(err.code === 'EADDRINUSE' ? '4611 已有程式使用，未操作該程式。' : err.message);
  process.exitCode=1;
}).finally(()=>{for(const child of live) child.kill();});
