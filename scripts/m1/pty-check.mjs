// Windows regression check. No credentials or real agent prompts needed.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const host=new URL('../../dist/server/server/m1/host.js',import.meta.url);
const count=()=>process.getActiveResourcesInfo().filter(x=>['PipeWrap','MessagePort','ProcessWrap'].includes(x)).length;
async function cycle(i,stop) {
  const command="process.stdin.once('data',d=>{console.log('result='+Number(d)*3);"+(stop?'':'process.exit(0);')+"});";
  const proc=fork(host,[process.execPath,'-e',command],{stdio:['ignore','ignore','ignore','ipc'],windowsHide:true,execArgv:[]});
  const timeout=setTimeout(()=>proc.kill(),9000);
  let output='';
  proc.on('message',m=>{
    if(m.ready)proc.send(String(1000+i)+'\r');
    if(m.data)output+=m.data;
    if(stop&&proc.connected&&output.includes('result='+(1000+i)*3))proc.send(false);
  });
  const [code]=await once(proc,'close');
  clearTimeout(timeout);
  assert.equal(code,0,'host did not exit cleanly');
  assert.ok(output.includes('result='+(1000+i)*3),'missing computed output');
}
for(const stop of [false,true]){
  await cycle(0,stop);
  await wait(200);
  const start=count();
  for(let i=1;i<=30;i++)await cycle(i,stop);
  await wait(500);
  const end=count();
  console.log({mode:stop?'explicit stop':'natural exit',cycles:30,start,end});
  assert.ok(end<=start+1,'retained resources in parent');
}
