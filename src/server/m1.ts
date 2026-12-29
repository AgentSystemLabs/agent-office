import { parseArgs } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import {
  mkdirSync,
  realpathSync,
  statSync,
  writeFileSync,
  readFileSync,
  watchFile,
  unwatchFile,
  utimesSync,
} from 'node:fs';
import path from 'node:path';
import { openBrowser } from './browser.js';
import { serveOffice } from './m1/host-server.js';

const { values, positionals } = parseArgs({
  args: process.argv.slice(3),
  allowPositionals: true,
  options: { port: { type: 'string' }, 'no-open': { type: 'boolean' } },
});
if (positionals.length > 1) throw Error('请指定一个项目目录。');
const project = realpathSync(positionals[0] || process.cwd());
if (!statSync(project).isDirectory()) throw Error('项目必须是本机目录。');
const port = Number(values.port || 4619);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('端口无效。');
const url = 'http://127.0.0.1:' + port;
const dataDir = path.join(
  homedir(),
  '.agent-office',
  'm1',
  createHash('sha256').update(project).digest('hex').slice(0, 20),
);
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const flag = path.join(dataDir, 'instance-' + port);
const instance = randomBytes(20).toString('hex');
let office: Awaited<ReturnType<typeof serveOffice>> | undefined;
try {
  office = await serveOffice({ project, port, dataDir, instance, discover: true });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
  try {
    const local = readFileSync(flag, 'utf8');
    const response = await fetch(url + '/health', { redirect: 'error', signal: AbortSignal.timeout(1800) });
    if (!response.ok || !local || (await response.text()) !== local) throw Error();
    if (!values['no-open']) utimesSync(flag, new Date(), new Date());
    console.log('同一项目的办公室正在运行。');
  } catch {
    throw Error('端口已被其他程序或项目占用，请通过 --port 指定其他端口。');
  }
}
if (office) {
  const running = office;
  writeFileSync(flag, instance, { mode: 0o600 });
  const launch = () => openBrowser(running.login());
  console.log('Agent Office  ·  ' + project + '\n' + url + '   |   Enter 重新打开   Ctrl+C 停止服务');
  if (!values['no-open']) launch();
  watchFile(flag, { interval: 450 }, (curr, prev) => {
    if (curr.mtimeMs > prev.mtimeMs) launch();
  });
  if (process.stdin.isTTY) process.stdin.on('data', () => launch());
  async function quit() {
    unwatchFile(flag);
    process.stdin.pause();
    await running.close();
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, quit);
}
