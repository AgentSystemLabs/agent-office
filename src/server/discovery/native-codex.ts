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
type DirectDelivery = 'accepted' | 'failed' | 'unknown';
type Delivery = DirectDelivery | 'queued';
type Inspection = {
  state: 'active' | 'idle' | 'unloaded' | 'restricted' | 'offline';
  turn?: string;
  direct?: boolean;
};
type Turn = { id?: string; status?: string };
type RpcResult = {
  userAgent?: string;
  data?: unknown[];
  nextCursor?: string | null;
  thread?: {
    id: string;
    ephemeral?: boolean;
    parentThreadId?: string | null;
    source?: string | { subAgent?: { thread_spawn?: { parent_thread_id?: string } } };
    canAcceptDirectInput?: boolean | null;
    status?: { type: string };
  };
  turnId?: string;
  turn?: Turn;
};

function inProgressId(turn?: Turn) {
  if (turn?.status === 'inProgress' && typeof turn.id === 'string' && turnId.test(turn.id)) return turn.id;
}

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
async function inspect(threadId?: string, expectedParent?: string, send?: { expected?: string; text: string }): Promise<{
  online?: true; info?: Inspection; delivery?: DirectDelivery;
} | undefined> {
  const restricted = { info: { state: 'restricted' } } as const;
  if (expectedParent !== undefined &&
    (typeof expectedParent !== 'string' || !uuid.test(expectedParent) || expectedParent === threadId)) return restricted;
  const { file, argv, env } = launcher(['app-server', 'proxy']);
  const proc = childProcess.spawn(file, argv, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  // @ts-expect-error Node accepts native pipe pairs here. The declared Web Streams adapter crashes on teardown in Node 24.
  const pipe = Duplex.from({ readable: proc.stdout, writable: proc.stdin });
  const ws = new WebSocket('ws://localhost/rpc', {
    createConnection: () => pipe as Socket, perMessageDeflate: false, maxPayload: 1024 * 1024,
  });
  let id = 0;
  let sent = false;
  const outcome = (accepted = false) => ({ delivery: accepted ? 'accepted' : sent ? 'unknown' : 'failed' } as const);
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
    if (method === 'turn/steer' || method === 'turn/start') sent = true;
    ws.send(JSON.stringify({ method, params, id: ++id }));
  });
  try {
    const connected = await new Promise<boolean>(resolve => {
      pending = () => resolve(false);
      ws.once('open', () => resolve(true));
    });
    if (!connected) return;
    const hello = await request('initialize', {
      clientInfo: { name: 'agent_office', version: '0.1.0' },
      capabilities: { experimentalApi: true }, // Thread.canAcceptDirectInput is opt-in.
    });
    if (typeof hello?.userAgent !== 'string' || !hello.userAgent.trim()) return;
    ws.send(JSON.stringify({ method: 'initialized' }));
    if (threadId === undefined) return { online: true };
    const unloaded = { info: { state: 'unloaded' } } as const;
    let cursor: string | undefined;
    for (;;) {
      const page = await request('thread/loaded/list', { limit: 100, cursor });
      if (!Array.isArray(page?.data)) return;
      if (page.data.includes(threadId)) break;
      if (page.nextCursor == null) return unloaded;
      if (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor === cursor) return;
      cursor = page.nextCursor;
    }
    const result = await request('thread/read', { threadId, includeTurns: false });
    if (!result) return;
    const thread = result.thread;
    if (thread?.id !== threadId || thread.ephemeral !== false || thread.parentThreadId !== (expectedParent ?? null))
      return restricted;
    const child = typeof thread.source === 'object' ? thread.source?.subAgent : undefined;
    if (child !== undefined && (!expectedParent || child?.thread_spawn?.parent_thread_id !== expectedParent)) return restricted;
    const status = thread.status?.type;
    const direct = thread.canAcceptDirectInput;
    if (direct === false) return restricted;
    if (status === 'notLoaded') return unloaded;
    if (status === 'idle') {
      if (direct !== true || send?.expected !== undefined) return restricted;
      if (!send) return { info: { state: 'idle', direct } };
      const ack = await request('turn/start', { threadId, input: [{ type: 'text', text: send.text }] });
      return outcome(!!inProgressId(ack?.turn));
    }
    // Older servers omit the capability. Only preserve steering for a known root.
    const legacyRoot = direct === undefined && !expectedParent;
    if (status !== 'active' || (direct !== true && !legacyRoot) || (send && !send.expected)) return restricted;
    const turns = await request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' });
    if (!Array.isArray(turns?.data) || turns.data.length !== 1) return restricted;
    const turn = inProgressId(turns.data[0] as Turn);
    if (!turn) return restricted;
    if (!send) return { info: { state: 'active', turn, direct } };
    if (turn !== send.expected) return restricted;
    const ack = await request('turn/steer', {
      threadId, expectedTurnId: send.expected, input: [{ type: 'text', text: send.text }],
    });
    return outcome(ack?.turnId === send.expected);
  } catch {
    return outcome();
  } finally {
    clearTimeout(timer);
    ws.terminate();
    proc.kill();
  }
}

export async function codexOnline(): Promise<boolean> {
  return (await inspect().catch(() => undefined))?.online === true;
}

export async function inspectCodex(thread: string, expectedParent?: string): Promise<Inspection> {
  if (typeof thread !== 'string' || !uuid.test(thread)) return { state: 'restricted' };
  return (await inspect(thread, expectedParent).catch(() => undefined))?.info ?? { state: 'offline' };
}

export async function activeTurn(thread: string): Promise<string | undefined> {
  return (await inspectCodex(thread)).turn;
}

function validInput(thread: string, text: string) {
  return typeof thread === 'string' && uuid.test(thread) &&
    typeof text === 'string' && text.length <= maxInput && !!text.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
}

export async function wakeCodex(thread: string, text: string, expectedParent?: string): Promise<DirectDelivery> {
  if (!validInput(thread, text)) return 'failed';
  return (await inspect(thread, expectedParent, { text }).catch(() => undefined))?.delivery ?? 'failed';
}

export async function deliverCodex(thread: string, text: string, expectedTurn?: string, expectedParent?: string): Promise<Delivery> {
  if (!validInput(thread, text)) return 'failed';
  try {
    if (expectedTurn !== undefined) {
      if (typeof expectedTurn !== 'string' || !turnId.test(expectedTurn)) return 'failed';
      return (await inspect(thread, expectedParent, { expected: expectedTurn, text }))?.delivery ?? 'failed';
    }
    // Codex rejects queued input to unloaded spawned sub-agents.
    if (expectedParent !== undefined) return 'failed';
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
