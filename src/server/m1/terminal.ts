import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import headless from '@xterm/headless';
import serialize from '@xterm/addon-serialize';
import type { WebSocket } from 'ws';
import { COLS, ROWS, names, type Provider, type Seat, type Update } from '../../shared/m1.js';
import { resolveCommand, WIN } from '../workers/process.js';
import { snapshotScreen } from '../workers/terminal.js';
import { screenSnapshot } from '../screen.js';

export function command(provider: Provider, args: string[]) {
  const cmd = resolveCommand(provider);
  if (!cmd) throw Error('找不到 ' + names[provider] + '，请先安装并确认 PATH。');
  if (!WIN || !/\.(bat|cmd)$/i.test(cmd)) return [cmd, ...args];
  // Use the installed Node launcher directly so quoted config never goes through cmd.
  if (provider === 'codex') {
    for (const dir of [path.dirname(cmd), path.join(homedir(), '.local', 'share', 'codex-cli')]) {
      const file = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (existsSync(file)) return [process.execPath, file, ...args];
    }
  }
  if (!/^[\w.:\\ -]+$/.test(cmd) || args.some((a) => !/^[\w.-]+$/.test(a)))
    throw Error('无法安全调用启动脚本，请在 PATH 中提供 ' + provider + '.exe。');
  return [process.env.ComSpec || 'cmd.exe', '/d', '/s', '/c', '""' + cmd + '" ' + args.join(' ') + '"'];
}

function mirror() {
  const term = new headless.Terminal({ cols: COLS, rows: ROWS, scrollback: 2000, allowProposedApi: true });
  const ser = new serialize.SerializeAddon();
  term.loadAddon(ser);
  return { term, snapshot: screenSnapshot(term, ser) };
}

export class Workstation {
  private display = mirror();
  private previous: string[] = [];
  private dirty = false;
  private proc?: ChildProcess;
  private owner?: WebSocket;
  private state: Seat['state'] = 'idle';
  private message = '未启动';
  private stopTimer?: NodeJS.Timeout;
  constructor(
    readonly i: number,
    public provider: Provider,
    private readonly broadcast: (msg: Update) => void,
    private readonly changed: () => void,
  ) {}

  status(ws: WebSocket): Seat {
    return {
      provider: this.provider,
      state: this.state,
      message: this.message,
      control: !this.owner ? 'free' : this.owner === ws ? 'mine' : 'other',
    };
  }
  get active() {
    return !!this.proc;
  }
  sendSnapshot(send: (update: Update) => void) {
    send({ type: 'reset', i: this.i, text: this.display.snapshot() });
    const frame = snapshotScreen(this.display.term, []);
    if (frame) send({ type: 'screen', i: this.i, frame });
  }
  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    const frame = snapshotScreen(this.display.term, this.previous);
    if (frame) this.broadcast({ type: 'screen', i: this.i, frame });
  }
  acquire(ws: WebSocket) {
    if (this.owner && this.owner !== ws && this.owner.readyState === this.owner.OPEN)
      throw Error('另一个窗口正在操作此工位。');
    this.owner = ws;
    this.changed();
  }
  release(ws: WebSocket) {
    if (this.owner === ws) {
      this.owner = undefined;
      this.changed();
    }
  }
  check(ws: WebSocket) {
    if (this.owner !== ws) throw Error('请先接管工位。');
  }
  write(ws: WebSocket, text: string) {
    this.check(ws);
    if (!this.proc?.connected || this.state !== 'running') throw Error('终端尚未就绪。');
    this.proc.send(text);
  }
  start(provider: Provider, project: string, config: { args: string[]; env: Record<string, string> }) {
    if (this.active) throw Error('工位已经在运行。');
    const [program, ...args] = command(provider, config.args);
    const env = { ...process.env, ...config.env };
    for (const key of [
      'CODEX_THREAD_ID',
      'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
      'NODE_CHANNEL_FD',
      'NODE_OPTIONS',
      'AGENT_OFFICE_PASSWORD',
    ])
      delete env[key];
    const host = fileURLToPath(new URL('host.js', import.meta.url));
    const proc = fork(host, [program, ...args], {
      cwd: project,
      env,
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    });
    this.proc = proc;
    this.provider = provider;
    this.state = 'starting';
    this.message = '启动中';
    this.display.term.dispose();
    const display = (this.display = mirror());
    this.previous = [];
    this.dirty = true;
    this.broadcast({ type: 'reset', i: this.i, text: '' });
    this.changed();
    let result = '';
    proc.on('message', (m: { data?: string; ready?: boolean; error?: string; exitCode?: number }) => {
      if (proc !== this.proc) return;
      if (m.ready && this.state === 'starting') {
        this.state = 'running';
        this.message = '终端在线';
        this.changed();
      }
      if (m.data) {
        display.term.write(m.data, () => {
          if (display !== this.display) return;
          this.dirty = true;
          this.broadcast({ type: 'data', i: this.i, text: m.data! });
        });
      }
      if (m.error) result = m.error;
      if (m.exitCode !== undefined) result = '进程已退出 · ' + m.exitCode;
    });
    proc.on('error', (err) => {
      result = err.message;
    });
    proc.once('close', (code) => {
      if (proc !== this.proc) return;
      clearTimeout(this.stopTimer);
      this.proc = undefined;
      this.message = this.state === 'stopping' ? '已结束' : result || '终端宿主退出 · ' + code;
      this.state = 'exit';
      this.changed();
    });
  }
  stop() {
    const proc = this.proc;
    if (!proc || this.state === 'stopping') return;
    this.state = 'stopping';
    this.message = '正在结束';
    this.changed();
    if (proc.connected) proc.send(false);
    this.stopTimer = setTimeout(() => {
      if (this.proc === proc) proc.kill();
    }, 5000);
  }
  async close() {
    if (this.proc) {
      const ended = new Promise<void>((resolve) => this.proc!.once('close', () => resolve()));
      this.stop();
      await ended;
    }
    this.display.term.dispose();
  }
}
