import type { NativeQuota, UsageWindow } from '../../shared/codex-office.js';
import type { Rpc } from './rpc.js';

/** Use only the backend's eligibility flag. Reset times and percentages are advisory. */
export async function readQuota(rpc: Rpc): Promise<NativeQuota> {
  const data = await rpc.request('account/rateLimits/read', {}, 8000);
  const limit = data.rateLimitsByLimitId?.codex ?? data.rateLimits;
  const windows: UsageWindow[] = [];
  for (const w of [limit?.primary, limit?.secondary]) {
    if (!Number.isFinite(w?.usedPercent) || w.usedPercent < 0 || w.usedPercent > 100) continue;
    const { windowDurationMins: minutes, resetsAt: reset } = w;
    windows.push({
      used: w.usedPercent,
      ...(Number.isSafeInteger(minutes) && minutes > 0 && minutes < 1000000 && { minutes }),
      ...(Number.isSafeInteger(reset) && reset > 0 && reset < 100000000000 && { reset: reset * 1000 }),
    });
  }
  return {
    ...(typeof data.ordinaryUsageAllowed === 'boolean' && { allowed: data.ordinaryUsageAllowed }),
    windows, checked: Date.now(),
  };
}
