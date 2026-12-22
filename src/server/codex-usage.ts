import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Usage } from '../shared/protocol.js';
import { isAgentEffort, isValidCodexModel, type AgentEffort } from '../shared/providers.js';

const TAIL_BYTES = 4 * 1024 * 1024;
const HEADER_BYTES = 1024 * 1024;
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** Keep the provider total; split cache reads and reasoning from their parent counters. */
export function codexTokenUsage(value: unknown): Usage | undefined {
  if (!value || typeof value !== 'object') return;
  const v = value as Record<string, unknown>;
  const { input_tokens: input, output_tokens: output, cached_input_tokens: cache, reasoning_output_tokens: reasoning, total_tokens: total } = v;
  const cacheWrite = v.cache_write_input_tokens ?? 0;
  if (![input, output, cache, reasoning, total, cacheWrite].every(count)) return;
  const i = input as number, o = output as number, c = cache as number, r = reasoning as number, cw = cacheWrite as number;
  if (c > i || r > o || !Number.isSafeInteger(i + o)) return;
  // Codex can emit synthetic context-window-only snapshots on error. Keep their reported
  // total, but make the incomplete breakdown explicit instead of treating it as billed usage.
  return { input: i - c, output: o - r, reasoning: r, cacheRead: c, cacheWrite: cw, totalTokens: total as number,
    cost: 0, costKnown: false, calls: 0, callsKnown: false, ...(total !== i + o ? { incomplete: true } : {}) };
}

/**
 * Read only the explicitly hooked root rollout, never enumerate other conversations. Bounds both
 * memory and I/O; cumulative counters let a tail read recover totals without replaying messages.
 * Rollout formats are not a stable API: unknown records fail closed instead of inventing usage.
 */
export class CodexUsageReader {
  private stamp = '';
  /** Valid for the most recent read only. Position disambiguates repeated model switches. */
  context?: { model: string; effort?: AgentEffort; turnId?: string; position: number };
  end?: { turnId: string; status: 'done' | 'failed' | 'cancelled' };
  read(file: string, sessionId: string, home: string): Usage | undefined {
    this.context = this.end = undefined;
    let fd: number | undefined;
    try {
      if (!path.isAbsolute(file) || !/^[a-zA-Z0-9-]{1,160}$/.test(sessionId)) return;
      const root = realpathSync(home);
      const target = realpathSync(file);
      const relative = path.relative(root, target).split(path.sep);
      if (!['sessions', 'archived_sessions'].includes(relative[0]) || relative.includes('..')) return;
      if (!path.basename(target).endsWith(`-${sessionId}.jsonl`)) return;
      fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile()) return;
      const stamp = `${target}:${sessionId}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
      if (stamp === this.stamp) return;
      const head = Buffer.alloc(Math.min(stat.size, HEADER_BYTES));
      const headBytes = readSync(fd, head, 0, head.length, 0);
      const firstNewline = head.subarray(0, headBytes).indexOf(10);
      if (firstNewline < 0) return;
      const meta = JSON.parse(head.subarray(0, firstNewline).toString('utf8'));
      if (meta.type !== 'session_meta' || meta.payload?.id !== sessionId) return;
      const start = Math.max(0, stat.size - TAIL_BYTES);
      const tail = Buffer.alloc(stat.size - start);
      const bytes = readSync(fd, tail, 0, tail.length, start);
      const buf = tail.subarray(0, bytes);
      let usage: Usage | undefined;
      // Read complete records backwards. An incomplete final line is retried after the next append.
      for (let end = buf.lastIndexOf(10); end > 0;) {
        const prev = buf.lastIndexOf(10, end - 1);
        if (prev < 0 && start) break;
        const line = buf.toString('utf8', prev + 1, end);
        end = prev;
        if (!/"(?:token_count|turn_context|thread_settings_applied|task_complete|turn_complete|turn_aborted|turn_failed)"/.test(line)) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const p = row?.payload;
        if (!p || p.agent_id || p.agent_type) continue;
        const event = row.type === 'event_msg' ? p.type : undefined;
        const turnId = typeof p.turn_id === 'string' && p.turn_id.length <= 160 ? p.turn_id : undefined;
        if (!usage && event === 'token_count') usage = codexTokenUsage(p.info?.total_token_usage);
        if (!this.end && turnId) {
          if (event === 'turn_aborted') this.end = { turnId, status: 'cancelled' };
          else if (event === 'turn_failed' || event === 'turn_complete' || event === 'task_complete') {
            this.end = { turnId, status: event === 'turn_failed' || p.error != null ? 'failed' : 'done' };
          }
        }
        if (!this.context) {
          const settings = event === 'thread_settings_applied' && (!p.thread_id || p.thread_id === sessionId);
          const c = settings ? p.thread_settings : row.type === 'turn_context' ? p : undefined;
          if (isValidCodexModel(c?.model)) {
            const level = c.reasoning_effort ?? c.effort;
            this.context = { model: c.model, effort: isAgentEffort(level) ? level : undefined, turnId, position: start + prev + 1 };
          }
        }
        if (usage && this.context && this.end) break;
      }
      this.stamp = stamp;
      return usage;
    } catch {
      // No data is preferable to exposing malformed, mismatched, or inaccessible files.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    return undefined;
  }
}
