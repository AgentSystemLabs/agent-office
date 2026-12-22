import { lstatSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import type { WorkerInfo } from '../shared/protocol.js';
import { isAgentEffort, isValidCodexModel, type AgentEffort } from '../shared/providers.js';
import type { CodexHookEvent } from './codex.js';
import type { CodexUsageReader } from './codex-usage.js';

interface Choice {
  model?: string;
  effort?: AgentEffort;
}

/** Apply a native selection without carrying a previous model's effort over to a different one. */
function apply(info: WorkerInfo, choice: Choice): boolean {
  const model = choice.model ?? info.model;
  const effort = choice.effort ?? (model === info.model ? info.effort : undefined);
  if (model === info.model && effort === info.effort) return false;
  info.model = model;
  info.effort = effort;
  if (info.usage?.model) info.usage.model = model;
  return true;
}

/** Only the worker's own CLI-generated file, never the source profile, login or project files.
 * Accept simple top-level TOML strings only. Anything ambiguous waits for a native report. */
function settings(file: string): Choice | undefined {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024) return;
    const root = readFileSync(file, 'utf8').split(/^\s*\[/m, 1)[0];
    if (/'''|"""/.test(root)) return;
    const model = /^\s*model\s*=\s*(["'])([A-Za-z0-9._:/-]+)\1\s*(?:#.*)?$/m.exec(root)?.[2];
    const effort = /^\s*model_reasoning_effort\s*=\s*(["'])([a-z]+)\1\s*(?:#.*)?$/m.exec(root)?.[2];
    if (isValidCodexModel(model) || isAgentEffort(effort)) {
      return { model: isValidCodexModel(model) ? model : undefined, effort: isAgentEffort(effort) ? effort : undefined };
    }
  } catch { /* First start, or an atomic rename in progress. */ }
}

/** One tracker per worker. A token-only append must never replay an old turn over a newer /model. */
export class CodexSelection {
  private watcher?: FSWatcher;
  private pending?: NodeJS.Timeout;
  private turnId?: string;
  private fromHook?: string;
  position = -1;

  reset() {
    this.position = -1;
    this.turnId = this.fromHook = undefined;
  }

  report(info: WorkerInfo, report: CodexHookEvent) {
    if (report.event === 'UserPromptSubmit' || report.event === 'SessionStart' || (report.turnId && report.turnId !== this.turnId)) {
      this.turnId = report.turnId;
      this.fromHook = undefined;
    }
    if (report.model) this.fromHook = report.model;
    apply(info, report);
  }

  context(info: WorkerInfo, c: CodexUsageReader['context']): boolean {
    if (!c || c.position <= this.position) return false;
    this.position = c.position;
    if (c.turnId && this.turnId && c.turnId !== this.turnId) return false;
    if (c.turnId && this.fromHook && c.model !== this.fromHook) return false;
    if (!c.turnId) this.fromHook = c.model;
    return apply(info, c);
  }

  /** Codex can persist /model before the next turn. Watch the directory to survive atomic replacements. */
  watch(home: string, info: WorkerInfo, changed: () => void) {
    this.close();
    try {
      if (!lstatSync(home).isDirectory()) return;
      const file = path.join(home, 'config.toml');
      let previous = settings(file);
      const watcher = watch(home, { persistent: false }, (_event, name) => {
        if (name !== null && name !== 'config.toml') return;
        clearTimeout(this.pending);
        this.pending = setTimeout(() => {
          const choice = settings(file);
          if (!choice || (previous?.model === choice.model && previous?.effort === choice.effort)) return;
          previous = choice;
          if (choice.model) this.fromHook = choice.model;
          if (apply(info, choice)) changed();
        }, 80);
        this.pending.unref();
      });
      watcher.on('error', () => watcher.close());
      this.watcher = watcher;
    } catch { /* Hooks and the root rollout still work on filesystems without watches. */ }
  }

  close() {
    clearTimeout(this.pending);
    this.watcher?.close();
    this.watcher = undefined;
  }
}
