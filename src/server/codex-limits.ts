import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import type { PlanLimits, PlanWindow } from '../shared/protocol.js';
import { PlanLimitsReader } from './limits.js';

export function parseCodexLimits(value: unknown): PlanLimits {
  const limits = value as { planType?: unknown; primary?: unknown; secondary?: unknown } | null;
  const windows: PlanWindow[] = [];
  for (const raw of [limits?.primary, limits?.secondary]) {
    const w = raw as { windowDurationMins?: number; usedPercent?: number; resetsAt?: number } | null;
    const label = w?.windowDurationMins === 300 ? '5h session' : w?.windowDurationMins === 10080 ? 'Week' : null;
    if (!label || typeof w?.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue;
    windows.push({
      label, pct: Math.max(0, Math.min(100, w.usedPercent)),
      resetsAt: typeof w.resetsAt === 'number' && w.resetsAt > 0 ? w.resetsAt * 1000 : undefined,
    });
  }
  return { windows, plan: typeof limits?.planType === 'string' ? limits.planType : undefined, at: Date.now() };
}

// Ask the signed-in CLI directly. No thread or turn is started, and the only data sent to
// the office is the plan name, percentages and reset times.
export class CodexLimitsReader extends PlanLimitsReader {
  protected override parse = parseCodexLimits;

  protected override ask(): Promise<unknown> {
    const bin = this.bin!;
    return new Promise((resolve) => {
      const shim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
      const child = spawn(shim ? process.env.ComSpec || 'cmd.exe' : bin,
        shim ? ['/d', '/s', '/c', '""' + bin + '" app-server"'] : ['app-server'],
        { env: this.env, cwd: tmpdir(), windowsHide: true, windowsVerbatimArguments: shim, stdio: ['pipe', 'pipe', 'ignore'] });
      const lines = createInterface({ input: child.stdout });
      const timer = setTimeout(() => { finish(null); child.kill(); }, 30_000);
      function finish(answer: unknown) {
        clearTimeout(timer);
        lines.close();
        child.stdin.end();
        resolve(answer);
      }
      child.once('error', () => finish(null));
      child.stdin.once('error', () => finish(null));
      child.once('close', () => finish(null));
      const send = (msg: object) => child.stdin.write(JSON.stringify(msg) + '\n');
      lines.on('line', (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg?.id === 1 && msg.result) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read', params: {} });
        } else if (msg?.id === 2 || msg?.id === 1) {
          finish(msg.result?.rateLimitsByLimitId?.codex ?? msg.result?.rateLimits ?? null);
        }
      });
      send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-office', version: '1' } } });
    }).catch(() => null);
  }
}
