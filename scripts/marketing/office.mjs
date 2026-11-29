import WebSocket from 'ws';
import { MarketingError } from './poke-config.mjs';

export async function withOffice(run, { name = 'Phòng Marketing', env = process.env } = {}) {
  if (!env.AGENT_OFFICE_PASSWORD) throw new MarketingError('Set AGENT_OFFICE_PASSWORD.');
  const base = new URL(env.AGENT_OFFICE_URL || 'http://127.0.0.1:4600');
  if (base.protocol !== 'https:' && (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))) {
    throw new MarketingError('Use a loopback or HTTPS AGENT_OFFICE_URL.');
  }
  const response = await fetch(new URL('/api/login', base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: env.AGENT_OFFICE_PASSWORD }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new MarketingError(`Office login returned HTTP ${response.status}.`);
  const cookie = response.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ');
  await response.body?.cancel();
  if (!cookie) throw new MarketingError('Office login did not return a session.');
  const url = new URL('/ws', base);
  url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('name', name);
  if (env.AGENT_OFFICE_FLOOR) url.searchParams.set('floor', env.AGENT_OFFICE_FLOOR);

  const ws = new WebSocket(url, { headers: { Cookie: cookie, Origin: base.origin }, handshakeTimeout: 10_000 });
  const office = { view: null, workers: new Map(), labels: {} };
  let pending;
  const send = (message) => ws.send(JSON.stringify(message));
  const wait = (match, command, { timeout = 10_000, warnings = true } = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new MarketingError('Office did not acknowledge the command.')), timeout);
    function done(error, value) {
      clearTimeout(timer);
      pending = undefined;
      if (error) reject(error);
      else resolve(value);
    }
    pending = {
      message(message) {
        if (match(message)) done(null, message);
        else if (warnings && message.t === 'toast' && message.level === 'warn') {
          done(new MarketingError('Office rejected the command. Check the office for details.'));
        }
      },
      fail: () => done(new MarketingError('Office WebSocket disconnected.')),
    };
    if (command) {
      try {
        send(command);
      } catch {
        pending.fail();
      }
    }
  });
  ws.on('error', () => pending?.fail());
  ws.on('close', () => pending?.fail());
  ws.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (message.t === 'welcome') {
      office.view = message;
      office.workers = new Map(message.workers.map((worker) => [worker.deskId, worker]));
      office.labels = message.plan.labels;
    } else if (message.t === 'worker.update') {
      for (const [deskId, worker] of office.workers) {
        if (worker.id === message.worker.id && deskId !== message.worker.deskId) office.workers.delete(deskId);
      }
      office.workers.set(message.worker.deskId, message.worker);
    } else if (message.t === 'worker.remove') {
      for (const [deskId, worker] of office.workers) {
        if (worker.id === message.workerId) office.workers.delete(deskId);
      }
    } else if (message.t === 'plan') {
      office.labels = message.plan.labels;
    }
    pending?.message(message);
  });
  try {
    const welcome = await wait((message) => message.t === 'welcome');
    const floor = welcome.peers.find((peer) => peer.id === welcome.you)?.floor;
    if (!floor || (env.AGENT_OFFICE_FLOOR && env.AGENT_OFFICE_FLOOR !== floor)) {
      throw new MarketingError('Choose a project floor in AGENT_OFFICE_FLOOR.');
    }
    return await run(Object.assign(office, {
      wait,
      chat: (text) => wait((message) => message.t === 'chat' && message.from === welcome.you && message.text === text, { t: 'chat', text }),
    }));
  } finally {
    ws.close();
  }
}

export async function tellDesk(office, deskId, prompt) {
  let worker = office.workers.get(deskId);
  if (!worker || worker.kind !== 'agent') throw new MarketingError(`${deskId} does not have an agent.`);
  if (['offline', 'exited'].includes(worker.status)) {
    await office.wait((message) => message.t === 'worker.update' && message.worker.id === worker.id
      && ['idle', 'working', 'done', 'needs_input'].includes(message.worker.status),
    { t: 'worker.resume', workerId: worker.id }, { timeout: 30_000 });
    worker = office.workers.get(deskId);
  }
  if (['starting', 'working', 'needs_input'].includes(worker.status)) {
    throw new MarketingError(`${deskId} is currently ${worker.status}.`);
  }
  const after = Date.now();
  await office.wait((message) => message.t === 'worker.update' && message.worker.id === worker.id
    && message.worker.lastInput?.at >= after,
  { t: 'worker.prompt', workerId: worker.id, prompt });
}

export async function postOfficeChat(text, env = process.env) {
  const { AGENT_OFFICE_HOOK_URL: hook, AGENT_OFFICE_WORKER_ID: worker, AGENT_OFFICE_HOOK_TOKEN: token } = env;
  if (!hook || !worker || !token) return withOffice((office) => office.chat(text), { env });
  const url = new URL('/office/marketing/chat', hook);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new MarketingError('Invalid office hook URL.');
  url.searchParams.set('worker', worker);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new MarketingError(`Office chat returned HTTP ${response.status}.`);
}
