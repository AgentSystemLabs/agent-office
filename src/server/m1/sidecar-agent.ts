// Installed as a standalone .mjs. Only the Antigravity App supplies agentapi and its data directory.
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';

const data = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
const win = process.platform === 'win32';
const entry = process.env.PATH?.split(path.delimiter)
  .filter((p) => path.isAbsolute(p) && !/^[\\/]{2}/.test(p))
  .flatMap((p) => (win ? ['agentapi.exe', 'agentapi.bat'] : ['agentapi']).map((name) => path.join(p, name)))
  .find((p) => statSync(p, { throwIfNoEntry: false })?.isFile());
if (!data || !path.isAbsolute(data) || !entry) process.exit(0);
// Windows ships a plain forwarding shim. Accept only that exact form, never pass text to cmd.exe.
const bat = win && entry.endsWith('.bat');
function forwardingTarget() {
  if (!entry) return;
  const info = lstatSync(entry);
  if (!info.isFile() || info.size > 4096) return;
  const source = readFileSync(entry, 'utf8').trim().replace(/^@?echo off[ \t]*\r?\n/i, '');
  const target = /^@?"([A-Za-z]:\\[^"\r\n%]*\\language_server(?:_windows_x64)?\.exe)"[ \t]+agentapi[ \t]+%\*$/i.exec(source)?.[1];
  if (target && statSync(target, { throwIfNoEntry: false })?.isFile()) return target;
}
const cli = bat ? forwardingTarget() : entry;
if (!cli) process.exit(0);
const prefix = bat ? ['agentapi'] : [];
const probe = (args = ['--help']) => spawnSync(cli, [...prefix, ...args], {
  encoding: 'utf8', timeout: 5000, maxBuffer: 65536, windowsHide: true,
});
const help = probe();
const known = /(?<![\w-])(?:send-message|(?:read|get|list|export|show)-(?:conversation|message|transcript|history)s?)(?![\w-])/g;
const commands = new Set(help.status === 0 ? (help.stdout + '\n' + help.stderr).match(known) : []);
if (commands.has('send-message')) {
  const usage = probe(['send-message', '--help']);
  if (usage.status === 0 && /(?<![\w-])--as-user(?![\w-])/.test(usage.stdout + '\n' + usage.stderr))
    commands.add('--as-user');
}
// App-managed logs must never include help text, prompts or command output.
console.log(JSON.stringify({ commands: [...commands] }));
if (!commands.has('--as-user')) process.exit(0);

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const channel = randomUUID(), client = randomUUID(), server = randomUUID();
const pipe = win ? '\\\\.\\pipe\\office-' + channel : '/tmp/office-' + channel;
const busy = new Set();
const listener = createServer((socket) => {
  socket.on('error', () => socket.destroy());
  socket.setTimeout(2000, () => socket.destroy());
  socket.setEncoding('utf8');
  let input = '', verified = false;
  socket.on('data', (chunk) => {
    input += chunk;
    if (input.length > (verified ? 128000 : 37)) return socket.destroy();
    while (input.includes('\n')) {
      const end = input.indexOf('\n');
      const line = input.slice(0, end);
      input = input.slice(end + 1);
      if (!verified) {
        if (line !== client) return socket.destroy();
        verified = true;
        socket.setTimeout(0);
        socket.write(server + '\n');
        continue;
      }
      try {
        const { id, thread, text, expires } = JSON.parse(line);
        if (
          typeof id !== 'string' || !uuid.test(id) ||
          typeof thread !== 'string' || !uuid.test(thread) ||
          typeof text !== 'string' || !text.trim() || text.length > 4352 ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) ||
          !Number.isSafeInteger(expires)
        ) return socket.destroy();
        if (Date.now() >= expires || busy.has(thread) || busy.size >= 8) {
          socket.write(id + ' failed\n');
          continue;
        }
        execFile(cli, [...prefix, 'send-message', '--as-user', thread, text], {
          timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 65536, windowsHide: true,
        }, (error, stdout) => {
          busy.delete(thread);
          // agentapi can exit zero with an error. Only the addressed receipt proves acceptance.
          let state = 'unknown';
          if (error?.code === 'ENOENT' || error?.code === 'EACCES') state = 'failed';
          try {
            const result = JSON.parse(stdout);
            const message = result.response?.sendMessage;
            if (result.error || result.response?.error || result.ok === false) state = 'failed';
            else if (!error && message?.recipientId === thread && message.content === text) state = 'accepted';
          } catch {
            // A missing or malformed receipt is ambiguous. Never retry or log stdout.
          }
          socket.write(id + ' ' + state + '\n');
        });
        busy.add(thread);
      } catch {
        return socket.destroy();
      }
    }
  });
});
listener.maxConnections = 16;
process.once('exit', () => listener.close());
listener.listen(pipe, () => {
  const file = path.join(data, 'office.json');
  const temp = file + '.' + channel;
  writeFileSync(temp, JSON.stringify({ channel, client, server }), { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
});
