// The Antigravity plan limits of the account this machine is signed in to (5-hour and week, for the
// Gemini models and for the Claude and GPT ones), under the Claude ones in the sidebar. `agy usage`
// prints them as tab-separated rows and starts no conversation.

import { execFile } from 'node:child_process';
import os from 'node:os';
import type { PlanLimits, PlanWindow } from '../shared/protocol.js';
import { PlanLimitsReader } from './limits.js';

const TIMEOUT_MS = 30_000;

export class AgyLimitsReader extends PlanLimitsReader {
  protected override ask(): Promise<string | null> {
    return new Promise((resolve) => {
      execFile(this.bin!, ['usage'], { cwd: os.tmpdir(), env: this.env, timeout: TIMEOUT_MS, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
    });
  }

  protected override parse(answer: unknown): PlanLimits {
    return { windows: parseAgyLimits(String(answer)), at: Date.now() };
  }
}

/** Rows like "Gemini Models\tFive Hour Limit Remaining\t81%\t2026-12-31T03:16:10Z"; the date is left out on an untouched window. */
export function parseAgyLimits(text: string): PlanWindow[] {
  const windows: PlanWindow[] = [];
  for (const line of text.split('\n')) {
    const [group, what = '', left = '', reset = ''] = line.split('\t').map((c) => c.trim());
    const span = /five\s*hour/i.test(what) ? '5h' : /week/i.test(what) ? 'week' : undefined;
    const pct = /^(\d+(?:\.\d+)?)%$/.exec(left);
    if (!span || !pct) continue;
    const resetsAt = Date.parse(reset);
    const name = group.replace(/ models$/i, '').replace(' and ', '/').slice(0, 24);
    // Its 5-hour window goes before its week, as the Claude ones do.
    const week = span === '5h' ? windows.findIndex((w) => w.label === `${name} week`) : -1;
    windows.splice(week < 0 ? windows.length : week, 0, {
      label: `${name} ${span}`,
      pct: Math.max(0, Math.min(100, 100 - Number(pct[1]))),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined,
    });
  }
  return windows;
}
