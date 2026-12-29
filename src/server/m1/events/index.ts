import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { names, type Activity, type Provider } from '../../../shared/m1.js';
import { CODEX_HOOK_EVENTS } from '../../codex.js';
import { swarmObserver } from './swarm.js';
export type { Activity };

const status: Record<string, string> = {
  SessionStart: '会话开始', UserPromptSubmit: '处理中', PreInvocation: '思考中',
  PostInvocation: '已响应', PreToolUse: '执行工具', PostToolUse: '工具返回',
  PermissionRequest: '等待授权', Stop: '本轮结束', Interrupt: '已中断',
  SubagentStart: '子任务开始', SubagentStop: '子任务结束', SessionEnd: '会话结束',
};
const windows = process.platform === 'win32';
const hook = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? 'hook.ts' : 'hook.js', import.meta.url));

function install(project: string, provider: Provider, endpoint: string) {
  const agy = provider === 'agy';
  const dir = path.join(project, agy ? '.agents' : '.codex');
  const file = path.join(dir, 'hooks.json');
  const args = [process.execPath, hook, provider, endpoint];
  // Codex uses the session PowerShell on Windows. Antigravity runs cmd.exe.
  if (windows && args.some(arg => /["%!$\x60\r\n]/.test(arg))) throw Error('安装路径中含有不支持的命令字符。');
  const command = windows
    ? (agy ? 'call ' : '& ') + args.map(arg => '"' + arg + '"').join(' ')
    : args.map(arg => "'" + arg.replaceAll("'", "'\"'\"'") + "'").join(' ');
  const handler = { type: 'command', command, timeout: 3 };
  const events = agy
    ? ['SessionStart', 'PreInvocation', 'PostInvocation', 'PreToolUse', 'PostToolUse', 'Stop']
    : [...CODEX_HOOK_EVENTS, 'SubagentStart', 'SubagentStop', 'SessionEnd'];
  const group = agy ? { matcher: '*', hooks: [handler] } : { hooks: [handler] };
  const config = Object.fromEntries(events.map(event =>
    [event, [agy && !event.endsWith('ToolUse') ? handler : group]]));
  const content = JSON.stringify(agy ? { 'office-m1': config } : { hooks: config }, null, 2) + '\n';
  if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir);
  if (!lstatSync(dir).isDirectory() || path.relative(dir, realpathSync.native(dir))) {
    throw Error('配置目录必须是项目内的普通目录。');
  }
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    if (existing.isFile() && existing.size === Buffer.byteLength(content) && readFileSync(file, 'utf8') === content) {
      return 'installed';
    }
    const suggestion = path.join(path.dirname(endpoint), provider + '-hooks.json');
    if (!lstatSync(suggestion, { throwIfNoEntry: false })) writeFileSync(suggestion, content, { flag: 'wx', mode: 0o600 });
    return 'exists';
  }
  writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
  return 'created';
}

type Launch = { provider: Provider; token: string; root?: string; confirmed?: boolean; retired: Set<string> };

export function createEvents(project: string, dataDir: string) {
  project = realpathSync.native(project);
  const swarm = swarmObserver(project);
  const launches = new Map<number, Launch>();
  const rows = new Map<string, Activity>();
  function receive(json: string) {
    const { provider, root: session, child, event, tool, launch, failed, missingRoot, resume } = JSON.parse(json);
    if ((provider !== 'agy' && provider !== 'codex') || typeof event !== 'string' || !Object.hasOwn(status, event)) return;
    if (typeof session !== 'string' || !/^[a-f0-9]{24}$/.test(session)
        || (child !== undefined && (typeof child !== 'string' || !/^[a-f0-9]{24}$/.test(child)))) return;
    const group = provider + '-' + session;
    const id = !child ? group : provider === 'agy' ? 'agy-' + child : group + '-' + child;
    // Some Antigravity events omit rootConversationId. Preserve a confirmed parent.
    const root = provider === 'agy' && !child ? rows.get(id)?.root ?? group : group;
    const name = (id === root ? names[provider as Provider] : '子成员') + ' · ' + id.slice(-6);
    const detail = typeof tool === 'string' && /^[a-zA-Z0-9_其他工具]{1,40}$/.test(tool) ? event + ' · ' + tool : event;
    const row: Activity = { id, root, provider, name, status: failed ? '工具失败' : status[event], detail, at: Date.now() };
    for (const [seat, run] of launches) {
      if (run.provider !== provider || run.token !== launch) continue;
      // A delayed Stop or SessionEnd for an old thread must not recreate it as an external CLI.
      if (resume && event === 'SessionStart' && id === root) run.retired.delete(root);
      if (run.retired.has(root)) return;
      if (id !== root) break;
      if (event === 'SessionStart' && run.root !== root) {
        if (run.root) {
          run.retired.add(run.root);
          for (const [key, item] of rows) if (item.root === run.root) {
            if (provider === 'agy') run.retired.add(key);
            rows.delete(key);
          }
          while (run.retired.size > 128) run.retired.delete(run.retired.values().next().value!);
        }
        run.root = root;
        run.confirmed = false;
      }
      if (run.root === root && !missingRoot) run.confirmed = true;
      if (run.root === root && run.confirmed) row.seat = seat;
      else row.status = '未关联';
    }
    rows.delete(id);
    rows.set(id, row);
    if (rows.size > 128) rows.delete(rows.keys().next().value!);
  }

  const endpoint = path.resolve(dataDir, 'hooks-m1.json');
  const key = randomUUID();
  const pipe = windows ? '\\\\.\\pipe\\office-m1-' + key : path.join(dataDir, key + '.sock');
  const server = createServer(socket => {
    let data = '';
    socket.setTimeout(1000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.setEncoding('utf8').on('data', chunk => {
      data += chunk;
      if (data.length > 1024) socket.destroy();
    }).on('end', () => {
      try { receive(data); } catch { /* Ignore incomplete writes. */ }
    });
  });
  server.on('error', () => console.warn('本地 Hooks 接收失败。'));
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const descriptor = JSON.stringify({ project, pipe });
  const temp = path.join(dataDir, key + '.tmp');
  writeFileSync(temp, descriptor, { flag: 'wx', mode: 0o600 });
  renameSync(temp, endpoint);
  server.listen(pipe).unref();

  return {
    install: (provider: Provider) => install(project, provider, endpoint),
    observe: swarm.observe,
    observing: swarm.observing,
    observationLost: swarm.observationLost,
    launch(provider: Provider, seat: number) {
      if (!Number.isSafeInteger(seat) || seat < 0 || seat >= 512) throw Error('无效工位');
      for (const [id, row] of rows) if (row.seat === seat) rows.delete(id);
      const token = randomUUID();
      launches.set(seat, { provider, token, retired: new Set() });
      return { args: provider === 'agy' ? ['--no-server'] : [], env: { OFFICE_M1_LAUNCH: token } };
    },
    snapshot(): Activity[] {
      for (const [id, row] of rows) if (Date.now() - row.at > 300_000) rows.delete(id);
      return [...swarm.snapshot(), ...Array.from(rows.values()).reverse()];
    },
    close() {
      swarm.close();
      server.close();
      try {
        if (readFileSync(endpoint, 'utf8') === descriptor) unlinkSync(endpoint);
      } catch { /* Directory already removed. */ }
      rows.clear();
      launches.clear();
    },
  };
}
