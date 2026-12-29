// Explicit integration check. Starts the installed CLIs in a new empty folder.
// Never accepts trust prompts or submits a task. Only interrupts its own PTYs.
import { once } from 'node:events';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { serveOffice } from '../../dist/server/server/m1/host-server.js';

const root = mkdtempSync(join(tmpdir(), 'office-cli-'));
const project = join(root, '项目 A');
mkdirSync(project);
const office = await serveOffice({ project, dataDir: join(root, 'local'), instance: 'test', port: 0 });
const origin = 'http://' + office.host;
let ws;
let cookie;
let queue = [];
function send(type, i, provider) {
  ws.send(JSON.stringify({ type, i, provider }));
}
async function until(check, label) {
  for (let n = 0; n < 500; n++) {
    const failure = queue.find(m => m.type === 'notice');
    if (failure) throw Error(failure.message);
    const index = queue.findIndex(check);
    if (index >= 0) return queue.splice(index, 1)[0];
    await wait(50);
  }
  throw Error('Timed out waiting for ' + label);
}
async function connect() {
  queue = [];
  ws = new WebSocket('ws://' + office.host + '/ws', { origin, headers: { cookie } });
  ws.on('message', data => queue.push(JSON.parse(data)));
  await once(ws, 'open');
  await until(m => m.type === 'init' && m.folder === project, 'project');
}
async function own(i) {
  send('acquire', i);
  await until(m => m.i === i && m.type === 'status' && m.seat.control === 'mine', 'ownership');
}
try {
  const res = await fetch(origin + '/api/link', {
    method: 'POST', body: new URL(office.login()).hash.slice(5), headers: { origin }
  });
  assert.equal(res.status, 200);
  cookie = res.headers.get('set-cookie').split(';')[0];
  await connect();
  for (const [i, provider] of ['codex', 'agy'].entries()) {
    await own(i);
    send('start', i, provider);
    await until(m => m.i === i && m.type === 'status' && m.seat.state === 'running', provider + ' start');
    await until(m => m.i === i && m.type === 'data' && m.text.length > 0, provider + ' output');
    await until(m => m.i === i && m.type === 'screen' && /codex|antigravity|trust|workspace|gemini/i.test(JSON.stringify(m.frame.lines)), provider + ' screen');
    send('release', i);
    await until(m => m.i === i && m.type === 'status' && m.seat.control === 'free' && m.seat.state === 'running', 'release');
    console.log(provider, 'running with visible CLI screen, released');
  }
  ws.close();
  await once(ws, 'close');
  await connect();
  for (const [i, provider] of ['codex', 'agy'].entries()) {
    await until(m => m.type === 'reset' && m.i === i && m.text.length > 0, provider + ' terminal restore');
    await until(m => m.type === 'screen' && m.i === i && m.frame.full, provider + ' 3D restore');
    await own(i);
    send('interrupt', i);
    await wait(800);
    if (!queue.some(m => m.type === 'status' && m.i === i && m.seat.state === 'exit')) send('stop', i);
    await until(m => m.i === i && m.type === 'status' && m.seat.state === 'exit', 'stop');
    console.log(provider, 'restored, sent Ctrl+C and confirmed exit');
  }
} finally {
  ws?.terminate();
  await office.close();
  // Windows can hold the PTY's working directory briefly after the IPC close.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}
await assert.rejects(fetch(origin + '/health'));
console.log('Service closed and port released');
