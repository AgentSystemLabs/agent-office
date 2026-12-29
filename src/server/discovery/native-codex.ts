import childProcess from 'node:child_process';
import type { Socket } from 'node:net';
import { Duplex } from 'node:stream';
import { WebSocket } from 'ws';
import { command } from '../m1/terminal.js';
import { resolveCommand, WIN } from '../workers/process.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const turnId = /^[A-Za-z0-9_-]{1,128}$/;
const timeout = 7000;
const maxInput = 4000 + 256; // Delivery limits user text separately, before adding the member address.
type Delivery = 'accepted' | 'queued' | 'failed' | 'unknown';
type RpcResult = {
  userAgent?: string;
  data?: unknown[];
  nextCursor?: string | null;
  thread?: {
    id: string;
    ephemeral?: boolean;
    parentThreadId?: string;
    source?: { subAgent?: unknown };
    canAcceptDirectInput?: boolean;
    status?: { type: string };
  };
  turnId?: string;
};

function launcher(args: string[]) {
  const exe = WIN && resolveCommand('codex.exe');
  const [file, ...argv] = exe ? [exe, ...args] : command('codex', args);
  if (/\.(bat|cmd)$/i.test(file) || /(?:^|[\\/])cmd(?:\.exe)?$/i.test(file) || argv[0] === '/d')
    throw Error('Codex requires a direct executable');
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['PATH', 'HOME', 'USERPROFILE', 'CODEX_HOME', 'SystemRoot', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP'])
    if (process.env[name]) env[name] = process.env[name];
  return { file, argv, env };
}

// The official proxy relays WebSocket bytes over stdio. The handshake URL never opens a TCP socket.
async function inspect(threadId?: string, steer?: { expected: string; text: string }) {
  const { file, argv, env } = launcher(['app-server', 'proxy']);
  const proc = childProcess.spawn(file, argv, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  // @ts-expect-error Node accepts native pipe pairs here. The declared Web Streams adapter crashes on teardown in Node 24.
  const pipe = Duplex.from({ readable: proc.stdout, writable: proc.stdin });
  const ws = new WebSocket('ws://localhost/rpc', {
    createConnection: () => pipe as Socket, perMessageDeflate: false, maxPayload: 1024 * 1024,
  });
  let id = 0;
  let sent = false;
  let pending: ((result?: RpcResult) => void) | undefined;
  const disconnected = () => pending?.();
  const timer = setTimeout(disconnected, timeout);
  proc.on('error', disconnected);
  pipe.on('error', disconnected);
  ws.on('error', disconnected);
  ws.on('close', disconnected);
  ws.on('message', bytes => {
    try {
      const msg = JSON.parse(bytes.toString());
      if (msg?.id !== id || msg.method) return;
      // Only an explicit request rejection proves the input wasn't accepted.
      if ([-32600, -32601, -32602].includes(msg.error?.code)) sent = false;
      pending?.(msg.error ? undefined : msg.result);
    } catch { disconnected(); }
  });
  const request = (method: string, params: object) => new Promise<RpcResult | undefined>(resolve => {
    pending = resolve;
    if (ws.readyState !== WebSocket.OPEN) return disconnected();
    if (method === 'turn/steer') sent = true;
    ws.send(JSON.stringify({ method, params, id: ++id }));
  });
  try {
    const connected = await new Promise<boolean>(resolve => {
      pending = () => resolve(false);
      ws.once('open', () => resolve(true));
    });
    if (!connected) return;
    const hello = await request('initialize', { clientInfo: { name: 'agent_office', version: '0.1.0' } });
    if (typeof hello?.userAgent !== 'string' || !hello.userAgent.trim()) return;
    ws.send(JSON.stringify({ method: 'initialized' }));
    if (threadId === undefined) return { online: true };
    let cursor: string | undefined;
    for (;;) {
      const page = await request('thread/loaded/list', { limit: 100, cursor });
      if (!Array.isArray(page?.data)) return;
      if (page.data.includes(threadId)) break;
      if (!page.nextCursor || page.nextCursor === cursor) return;
      cursor = page.nextCursor;
    }
    const thread = (await request('thread/read', { threadId, includeTurns: false }))?.thread;
    if (thread?.id !== threadId || thread.ephemeral || thread.status?.type !== 'active' ||
        thread.canAcceptDirectInput === false ||
        ((thread.parentThreadId || thread.source?.subAgent) && thread.canAcceptDirectInput !== true)) return;
    const turns = await request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' });
    const turn = turns?.data?.[0] as { status?: string; id?: string } | undefined;
    if (turn?.status !== 'inProgress' || typeof turn.id !== 'string' || !turnId.test(turn.id)) return;
    if (!steer) return { active: turn.id };
    if (turn.id !== steer.expected) return;
    const ack = await request('turn/steer', {
      threadId, expectedTurnId: steer.expected, input: [{ type: 'text', text: steer.text }],
    });
    return { accepted: ack?.turnId === steer.expected, sent };
  } catch {
    return { sent };
  } finally {
    clearTimeout(timer);
    ws.terminate();
    proc.kill();
  }
}

export async function codexOnline(): Promise<boolean> {
  return (await inspect().catch(() => undefined))?.online === true;
}

export async function activeTurn(thread: string): Promise<string | undefined> {
  if (typeof thread !== 'string' || !uuid.test(thread)) return;
  return (await inspect(thread).catch(() => undefined))?.active;
}

export async function deliverCodex(thread: string, text: string, expectedTurn?: string): Promise<Delivery> {
  if (typeof thread !== 'string' || !uuid.test(thread) ||
      typeof text !== 'string' || text.length > maxInput || !text.trim() || text.includes('\0'))
    return 'failed';
  try {
    if (expectedTurn !== undefined) {
      if (typeof expectedTurn !== 'string' || !turnId.test(expectedTurn)) return 'failed';
      const result = await inspect(thread, { expected: expectedTurn, text });
      return result?.accepted ? 'accepted' : result?.sent ? 'unknown' : 'failed';
    }
    // An explicit endpoint prevents the CLI from creating an embedded server when the daemon disappears.
    const { file, argv, env } = launcher(['queue', '--remote', 'unix://', '--thread', thread, '--message=' + text]);
    return await new Promise<Delivery>(resolve => {
      childProcess.execFile(file, argv, { env, windowsHide: true, timeout, maxBuffer: 65536 }, (error, stdout, stderr) => {
        if (error) {
          const rejected = /thread not found|is archived|direct app-server input is not allowed|queue is unavailable|does not support|queue is full/i.test(stderr);
          resolve(rejected || error.code === 'ENOENT' || error.code === 'EACCES' ? 'failed' : 'unknown');
          return;
        }
        const ack = /^Queued message \S+ for thread ([\da-f-]+)\.$/.exec(stdout.trim());
        resolve(ack?.[1] === thread ? 'queued' : 'unknown');
      });
    });
  } catch { return 'failed'; }
}
