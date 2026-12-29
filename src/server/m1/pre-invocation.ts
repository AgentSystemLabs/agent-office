// Installed as an independent .mjs file, using only node builtins. No office process is required.
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
async function run() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) <= 2 ** 21) chunks.push(chunk);
  }
  if (size > 2 ** 21) return;
  const { hookEventName, conversationId: id, transcriptPath } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (hookEventName !== 'PreInvocation' || typeof id !== 'string' || !uuid.test(id)) return;
  const ticket = path.join(dir, 'agent-office-' + id + '.json');
  const stat = lstatSync(ticket, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 512) return;
  // Both CLI and App can invoke global hooks. Accept only this App conversation's own transcript.
  if (typeof transcriptPath !== 'string') return;
  const actual = transcriptPath.startsWith('~/.gemini/')
    ? path.join(dir, '..', transcriptPath.slice(10))
    : transcriptPath;
  if (!path.isAbsolute(actual) || /^[\\/]{2}/.test(actual)) return;
  const brain = path.join(dir, '..', 'antigravity', 'brain');
  const expected = path.join(id, '.system_generated', 'logs', 'transcript.jsonl');
  if (
    path.relative(path.join(brain, expected), actual) &&
    path.relative(path.join(realpathSync.native(brain), expected), actual)
  )
    return;
  const { channel, nonce, expires } = JSON.parse(readFileSync(ticket, 'utf8'));
  if (!uuid.test(channel) || !uuid.test(nonce) || !Number.isSafeInteger(expires) || Date.now() >= expires) return;
  const pipe =
    process.platform === 'win32' ? '\\\\.\\pipe\\office-' + channel : path.join(tmpdir(), 'office-' + channel);
  const socket = createConnection(pipe);
  socket.setTimeout(1200, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.once('connect', () => socket.write(nonce + '\n'));
  let payload = '';
  socket.setEncoding('utf8');
  socket.on('data', (data) => {
    payload += data;
    if (payload.length > 32000) return socket.destroy();
    if (!payload.endsWith('\n')) return;
    socket.removeAllListeners('data');
    try {
      const { thread, text } = JSON.parse(payload);
      if (thread === id && typeof text === 'string' && text.length <= 4000 && text.trim() && Date.now() < expires) {
        wrote = true;
        process.stdout.write(JSON.stringify({ injectSteps: [{ userMessage: text }] }), () => socket.end('ok'));
        return;
      }
    } catch {
      /* Ignore incomplete replies. */
    }
    socket.destroy();
  });
}
let wrote = false;
process.once('beforeExit', () => {
  if (!wrote) process.stdout.write('{}');
});
run().catch(() => {});
