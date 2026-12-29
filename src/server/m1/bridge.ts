import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const group = 'agent-office-input-v1';
export const threadId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false });
const privateFile = { flag: 'wx', mode: 0o600 };
const win = process.platform === 'win32';
function read(file: string, limit = 1024 * 1024) {
  const info = stat(file);
  if (!info) return '';
  if (!info.isFile() || !info.size || info.size > limit) throw Error('无法安全读取本机配置。');
  return readFileSync(file, 'utf8');
}

export function antigravityBridge(dir = path.join(homedir(), '.gemini', 'config')) {
  const file = path.join(dir, 'hooks.json');
  const script = path.join(dir, group + '.mjs');
  const source = readFileSync(
    new URL(import.meta.url.endsWith('.ts') ? 'pre-invocation.ts' : 'pre-invocation.js', import.meta.url),
    'utf8',
  );
  const args = [process.execPath, script];
  const command = win
    ? 'call ' + args.map((p) => '"' + p + '"').join(' ')
    : args.map((p) => "'" + p.replaceAll("'", "'\"'\"'") + "'").join(' ');
  const definition = { PreInvocation: [{ type: 'command', command, timeout: 3 }] };
  function configuration() {
    if (!stat(dir)?.isDirectory()) throw Error('缺少配置目录。');
    const original = read(file);
    const config = JSON.parse(original.replace(/^\uFEFF/, '') || '{}');
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('配置格式有误。');
    return { original, config };
  }
  function installed() {
    try {
      return read(script) === source && JSON.stringify(configuration().config[group]) === JSON.stringify(definition);
    } catch {
      return false;
    }
  }
  // Only called after explicit user opt-in. Preserve the original bytes and all unrelated entries.
  function install() {
    if (installed()) return;
    if (win && args.some((p) => /["%!\x60$&|<>\r\n^]/.test(p))) throw Error('不支持此命令路径。');
    if (!stat(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { original, config } = configuration();
    const existing = read(script);
    if ((existing && existing !== source) || Object.hasOwn(config, group)) throw Error('已有同名配置。');
    if (!existing) writeFileSync(script, source, privateFile);
    const suffix = randomUUID();
    const temp = file + '.' + suffix + '.tmp';
    const addition = JSON.stringify({ [group]: definition }, null, 2).slice(1);
    const content =
      (original || '{}').trimEnd().slice(0, -1).trimEnd() + (Object.keys(config).length ? ',' : '') + addition + '\n';
    JSON.parse(content.replace(/^\uFEFF/, ''));
    if (original) writeFileSync(file + '.' + suffix + '.bak', original, privateFile);
    writeFileSync(temp, content, privateFile);
    try {
      if (read(file) !== original) throw Error('配置已被其他程序修改。');
      renameSync(temp, file);
    } finally {
      if (stat(temp)) unlinkSync(temp);
    }
    if (!installed()) throw Error('钩子校验未通过。');
  }

  // A ticket contains no prompt. The narrowly addressed, one-shot IPC server keeps it in memory.
  const pending = new Set<() => void>();
  let closed = false;
  async function enqueue(
    thread: string,
    text: string,
    receipt: (state: 'picked' | 'expired' | 'unknown') => void,
    ttl = 180000,
  ) {
    if (closed || !threadId.test(thread) || !installed() || !text.trim() || text.length > 4000)
      throw Error('不可投递。');
    const ticket = path.join(dir, 'agent-office-' + thread + '.json');
    const channel = randomUUID(),
      nonce = randomUUID();
    const pipe = win ? '\\\\.\\pipe\\office-' + channel : path.join(tmpdir(), 'office-' + channel);
    const expires = Date.now() + ttl;
    const info = JSON.stringify({ channel, nonce, expires });
    const clients = new Set<Socket>();
    let claimed = false,
      finished = false;
    const server = createServer((socket) => {
      if (claimed || clients.size >= 4) return socket.destroy();
      clients.add(socket);
      socket.on('close', () => clients.delete(socket));
      socket.on('error', () => socket.destroy());
      socket.setTimeout(1600, () => socket.destroy());
      socket.setEncoding('utf8');
      let input = '';
      socket.on('data', (data) => {
        input += data;
        if (input.length > 37 || claimed || Date.now() >= expires) return socket.destroy();
        if (!input.endsWith('\n')) return;
        if (input !== nonce + '\n') return socket.destroy();
        claimed = true;
        socket.removeAllListeners('data');
        let reply = '';
        socket.on('data', (chunk) => {
          reply += chunk;
          if (reply.length > 2) socket.destroy();
        });
        socket.on('close', () => finish(reply === 'ok' ? 'picked' : 'unknown'));
        socket.write(JSON.stringify({ thread, text }) + '\n');
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(pipe, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    try {
      if (closed) throw Error('已断开。');
      const last = read(ticket, 512);
      if (last) {
        const old = JSON.parse(last);
        if (
          !threadId.test(old.channel) ||
          !threadId.test(old.nonce) ||
          !Number.isSafeInteger(old.expires) ||
          old.expires > Date.now()
        )
          throw Error('请等待上一条消息取件。');
        unlinkSync(ticket);
      }
      writeFileSync(ticket, info, privateFile);
    } catch (error) {
      server.close();
      throw error;
    }
    const cancel = () => finish(claimed ? 'unknown' : 'expired');
    const timer = setTimeout(cancel, Math.max(1, expires - Date.now()));
    pending.add(cancel);
    server.on('error', cancel);
    function finish(state: 'picked' | 'expired' | 'unknown') {
      if (finished) return;
      finished = true;
      pending.delete(cancel);
      clearTimeout(timer);
      server.close();
      for (const socket of clients) socket.destroy();
      try {
        if (read(ticket, 512) === info) unlinkSync(ticket);
      } catch {
        /* Expired tickets carry no content. */
      }
      receipt(state);
    }
  }
  return {
    installed,
    install,
    enqueue,
    close() {
      closed = true;
      for (const cancel of pending) cancel();
    },
  };
}
