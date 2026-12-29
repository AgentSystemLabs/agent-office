import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { threadId } from './bridge.js';

const name = 'agent-office-v1';
const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });
type Result = 'accepted' | 'failed' | 'unknown';

export function antigravitySidecar(dir = path.join(homedir(), '.gemini', 'config')) {
  const parent = path.join(dir, 'sidecars');
  const folder = path.join(parent, name);
  const script = path.join(folder, 'sidecar-agent.mjs');
  const file = path.join(folder, 'sidecar.json');
  const endpoint = path.join(dir, '..', 'antigravity', 'sidecar_data', name, 'data', 'office.json');
  const source = readFileSync(
    new URL(import.meta.url.endsWith('.ts') ? 'sidecar-agent.ts' : 'sidecar-agent.js', import.meta.url),
    'utf8',
  );
  const definition = JSON.stringify({
    display_name: 'Agent Office',
    description: '允许本机办公室向指定的现有对话发送消息。不会创建对话或自动重发。',
    command: process.execPath,
    args: [script],
    restart_policy: 'on-failure',
  }, null, 2) + '\n';

  function matches(file: string, content: string) {
    const info = stat(file);
    return info?.isFile() && info.size === Buffer.byteLength(content) && readFileSync(file, 'utf8') === content;
  }
  function installed() {
    try {
      return [dir, parent, folder].every((p) => stat(p)?.isDirectory()) &&
        matches(file, definition) && matches(script, source);
    } catch {
      return false;
    }
  }
  // Only add our own files. The user reviews and enables them separately in the App.
  function install() {
    if (installed()) return;
    for (const p of [dir, parent]) {
      if (!stat(p)) mkdirSync(p, { recursive: true, mode: 0o700 });
      if (!stat(p)?.isDirectory()) throw Error('配置目录无效。');
    }
    if (stat(folder)) throw Error('已有同名 Sidecar，请先核对。');
    mkdirSync(folder, { mode: 0o700 });
    const options = { flag: 'wx', mode: 0o600 };
    writeFileSync(script, source, options);
    writeFileSync(file, definition, options);
    if (!installed()) throw Error('Sidecar 校验未通过。');
  }

  let closed = false;
  let connection: Socket | undefined;
  let current = '';
  let active = false;
  const pending = new Map<string, (state: Result) => void>();
  function disconnect() {
    connection?.destroy();
    connection = undefined;
    current = '';
    active = false;
    for (const finish of pending.values()) finish('unknown');
  }
  function online(): boolean {
    if (closed) return false;
    try {
      const info = stat(endpoint);
      if (
        !info?.isFile() || info.size > 512 ||
        (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) ||
        !installed()
      ) {
        disconnect();
        return false;
      }
      const ticket = readFileSync(endpoint, 'utf8');
      if (connection && !connection.destroyed && current === ticket) return active;
      disconnect();
      const { channel, client, server } = JSON.parse(ticket);
      if (![channel, client, server].every((s) => typeof s === 'string' && threadId.test(s))) return false;
      const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\office-' + channel : '/tmp/office-' + channel;
      const socket = createConnection(pipe);
      connection = socket;
      current = ticket;
      socket.unref();
      socket.on('error', () => socket.destroy());
      socket.on('close', () => {
        if (connection === socket) disconnect();
      });
      socket.setTimeout(2000, () => socket.destroy());
      // A stale/reused pipe cannot collect prompts without the second independent proof.
      socket.once('connect', () => socket.write(client + '\n'));
      socket.setEncoding('utf8');
      let input = '';
      socket.on('data', (data) => {
        if (connection !== socket) return;
        input += data;
        if (input.length > 4096) return socket.destroy();
        while (input.includes('\n')) {
          const end = input.indexOf('\n');
          const line = input.slice(0, end);
          input = input.slice(end + 1);
          if (!active) {
            if (line !== server) return socket.destroy();
            socket.setTimeout(0);
            active = true;
            continue;
          }
          const [id, result] = line.split(' ');
          if (result !== 'accepted' && result !== 'failed' && result !== 'unknown') return socket.destroy();
          pending.get(id)?.(result);
        }
      });
    } catch {
      disconnect();
    }
    return false;
  }

  async function send(thread: string, text: string): Promise<Result> {
    if (
      typeof thread !== 'string' || !threadId.test(thread) ||
      typeof text !== 'string' || !text.trim() || text.length > 4352 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) ||
      pending.size >= 8 || !online() || !connection
    ) return 'failed';
    const socket = connection;
    const id = randomUUID();
    return new Promise<Result>((resolve) => {
      const timer = setTimeout(() => socket.destroy(), 12000);
      pending.set(id, (state) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(state);
      });
      socket.write(JSON.stringify({ id, thread, text, expires: Date.now() + 3000 }) + '\n');
    });
  }
  return {
    install,
    installed,
    online,
    send,
    close() {
      closed = true;
      disconnect();
    },
  };
}
