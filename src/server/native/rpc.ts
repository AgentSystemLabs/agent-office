import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { Duplex } from 'node:stream';
import path from 'node:path';
import WebSocket from 'ws';
import { codexEnvironmentHome } from '../codex-environments.js';
import type { CodexEnvironment } from '../../shared/providers.js';

export type Json = Record<string, any>;
export type RpcId = number | string;
export interface Rpc {
  request(method: string, params: Json, timeout?: number): Promise<Json>;
  answer(id: RpcId, result?: Json): void;
  event?: (method: string, params: Json, id?: RpcId) => void;
  disconnected?: () => void;
  close(): void;
}

export function nativeEnabled() {
  return process.env.AGENT_OFFICE_LOCAL_ONLY === '1' && process.env.AGENT_OFFICE_CODEX_NATIVE === '1';
}

export const nativeId = (provider: CodexEnvironment) => provider === 'codex-plus' ? 'openai' : 'proxy';

/** The only credentials used are the ones the official, profile-specific server already manages.
 * No Auth file, key, token, parent agent environment or conversation is copied into the proxy. */
export function proxyEnv(provider: CodexEnvironment): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ['PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'ComSpec', 'ProgramFiles', 'USERPROFILE', 'HOME',
    'APPDATA', 'LOCALAPPDATA', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  env.CODEX_HOME = codexEnvironmentHome(provider);
  return env;
}

export function nativeBinary(provider: CodexEnvironment): string {
  const home = codexEnvironmentHome(provider);
  const managed = path.join(home, 'packages', 'app-server-daemon', 'current', 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  return process.env.AGENT_OFFICE_NATIVE_BINARY || (existsSync(managed) ? managed : process.env.AGENT_OFFICE_CODEX_BINARY || 'codex');
}

/** Only safe, stable codes go to the browser. RPC errors can contain account or request data. */
export class OfficeError extends Error {
  constructor(readonly code: string) { super(code); }
}

export function describeError(err: unknown, fallback = 'connection'): string {
  if (err instanceof OfficeError) return err.code;
  const message = typeof err === 'object' && err ? String((err as Json).message ?? '') : '';
  if (/invalid_encrypted_content|encrypted content/i.test(message)) return 'encrypted';
  if (/already (?:in use|loaded|active|running)|(?:thread|session).*(?:lock|another (?:process|app)|another.*own)|in use by/i.test(message)) return 'occupied';
  if (/usage limit|rate limit|quota|billing|429|exhausted|reached.*limit/i.test(message)) return 'limit';
  if (/API key|not logged|sign[ -]?in|authenticat|unauthorized|401|missing environment/i.test(message)) return 'login';
  if (/model|reasoning.*effort/i.test(message)) return 'model';
  if (/sandbox|approval|reviewer|permission/i.test(message)) return 'permission';
  if (/thread.*not found|no saved thread|not persisted/i.test(message)) return 'missing';
  if (/timeout|timed out/i.test(message)) return 'timeout';
  return fallback;
}

const same = (a: string, b: string) => path.relative(realpathSync.native(a), realpathSync.native(b)) === '';

/** The proxy is a byte tunnel to the native local socket. It expects a WebSocket handshake,
 * not the newline-delimited transport used by app-server --stdio. No listening TCP port. */
class NativeRpc implements Rpc {
  event?: Rpc['event'];
  disconnected?: Rpc['disconnected'];
  private closed = false;
  private count = 0;
  private pending = new Map<number, { accept: (msg: Json) => void; reject: (err: Error) => void }>();
  private child: ChildProcess;
  private ws: WebSocket;
  private ready: Promise<void>;

  constructor(provider: CodexEnvironment, cwd: string, env: Record<string, string>) {
    const child = spawn(nativeBinary(provider), ['app-server', 'proxy'], { cwd, env, windowsHide: true, stdio: ['pipe','pipe','ignore'] });
    this.child = child;
    const pipe = Duplex.from({ writable: child.stdin, readable: child.stdout } as unknown as Parameters<typeof Duplex.from>[0]);
    const stop = () => this.stop(true);
    child.on('error', stop);
    child.on('exit', stop);
    child.stdin.on('error', stop);
    pipe.on('error', stop);
    // ws uses a node:http ClientRequest. This connection is always our own subprocess.
    this.ws = new WebSocket('ws://localhost/', {
      createConnection: () => pipe as import('node:net').Socket,
      perMessageDeflate: false, handshakeTimeout: 5000, maxPayload: 16 * 1024 * 1024, followRedirects: false,
    });
    this.ready = new Promise<void>((resolve, reject) => {
      this.ws.once('open', resolve);
      const fail = () => reject(new OfficeError('connection'));
      this.ws.once('error', fail);
      this.ws.once('close', fail);
    });
    this.ws.on('error', stop);
    this.ws.on('close', stop);
    this.ws.on('message', raw => {
      try {
        const msg = JSON.parse(raw.toString());
        if (typeof msg?.method === 'string') {
          this.event?.(msg.method, msg.params ?? {}, msg.id);
        } else {
          const wait = this.pending.get(msg?.id);
          if (msg?.error) wait?.reject(new OfficeError(describeError(msg.error, 'native')));
          else if (msg?.result && typeof msg.result === 'object') wait?.accept(msg.result);
          else wait?.reject(new OfficeError('protocol'));
        }
      } catch { stop(); }
    });
  }

  async init(home: string) {
    await this.ready;
    const result = await this.request('initialize', {
      clientInfo: { name: 'agent_office_local', title: 'Agent Office', version: '0.1.0' },
      capabilities: { experimentalApi: true, requiredHumanApproval: true },
    });
    if (typeof result.codexHome !== 'string' || !same(result.codexHome, home)) throw new OfficeError('profile');
    this.send({ method: 'initialized' });
  }

  private send(data: Json) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) throw new OfficeError('connection');
    this.ws.send(JSON.stringify(data));
  }

  async request(method: string, params: Json, timeout = 15_000): Promise<Json> {
    const id = ++this.count;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Json>((accept, reject) => {
        timer = setTimeout(() => reject(new OfficeError('timeout')), timeout);
        this.pending.set(id, { accept, reject });
        this.send({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  answer(id: RpcId, result?: Json) {
    this.send(result ? { id, result } : { id, error: { code: -32601, message: 'Request not supported' } });
  }

  private stop(failed: boolean) {
    if (this.closed) return;
    this.closed = true;
    for (const wait of this.pending.values()) wait.reject(new OfficeError('connection'));
    this.pending.clear();
    this.ws.terminate();
    this.child.stdin?.end();
    // Only the disposable byte relay belongs to this office. Never stop the native daemon.
    if (this.child.exitCode === null) this.child.kill();
    if (failed) this.disconnected?.();
  }

  close() { this.stop(false); }
}

export function checkedProfile(provider: CodexEnvironment) {
  if (!nativeEnabled()) throw new OfficeError('disabled');
  const env = proxyEnv(provider);
  const home = env.CODEX_HOME;
  const other = codexEnvironmentHome(provider === 'codex-plus' ? 'codex-fly' : 'codex-plus');
  if (!path.isAbsolute(home) || !existsSync(home) || path.resolve(home) === path.resolve(other) ||
    (existsSync(other) && same(home, other))) throw new OfficeError('profile');
  return env;
}

export async function openNative(provider: CodexEnvironment): Promise<Rpc> {
  const env = checkedProfile(provider);
  const home = env.CODEX_HOME;
  const rpc = new NativeRpc(provider, home, env);
  try {
    await rpc.init(home);
    return rpc;
  } catch (error) {
    rpc.close();
    throw new OfficeError(describeError(error));
  }
}

export async function withNative<T>(provider: CodexEnvironment, fn: (client: Rpc) => Promise<T>): Promise<T> {
  const rpc = await openNative(provider);
  try { return await fn(rpc); } finally { rpc.close(); }
}
