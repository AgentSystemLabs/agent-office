// Codex: its native lifecycle hooks (see ../codex.ts), set on its command line, report on
// /hooks/codex; its usage is read from the root session's rollout (see codex-usage.ts).
import { isCodexEnvironment } from '../../shared/providers.js';
import { prepareCodexWorker, codexEnvironmentArgs, codexWorkerHome } from '../codex-environments.js';
import { homedir } from 'node:os';
import path from 'node:path';
import { codexHookArgs, codexModelArgs, normalizeCodexHook, writeCodexHook } from '../codex.js';
import { CodexUsageReader } from '../codex-usage.js';
import { CodexSelection } from '../codex-selection.js';
import { CodexTurns, codexOutcome } from '../codex-turns.js';
import { codexMcpArgs } from '../office-workers.js';
import { reduceLifecycle, type ToolTracker } from '../workers/lifecycle.js';
import type { WorkerHandle } from '../workers/types.js';
import type { ProviderAdapter } from './types.js';

interface CodexState {
  usage: CodexUsageReader;
  selection: CodexSelection;
  pendingWatch?: symbol;
  turns: CodexTurns;
  /** Where its sessions are logged (see codexHome). */
  home?: string;
  /** Its root session's rollout, as its hooks name it. */
  transcript?: string;
  /** Its tool calls in flight, and which of them wait on the person (see tracker). */
  tools: Map<string, string>;
  pending: Set<string>;
  permissionUnknown?: boolean;
}

interface CodexSetup {
  hook?: string;
  dataDir?: string;
  mcpScript?: string;
}

/** Where a Codex worker's sessions are logged, for reading its usage. */
function codexHome(cwd: string, env: NodeJS.ProcessEnv): string {
  return path.resolve(cwd, env.CODEX_HOME || path.join(env.HOME || homedir(), '.codex'));
}

/**
 * Codex's hooks never say a question was answered, so its tool calls are followed one by one: one
 * that asks the person something, or wants permission, keeps it needing input until it's over.
 */
function tracker(s: CodexState): ToolTracker {
  return {
    clear() {
      s.tools.clear();
      s.pending.clear();
      s.permissionUnknown = false;
    },
    started(tool, toolUseId) {
      if (toolUseId && s.tools.size < 256) s.tools.set(toolUseId, tool ?? '');
      if (/(?:^|[._])(?:AskUserQuestion|ask_user_question|request_user_input|request_user_input_async)$/.test(tool ?? '')) {
        if (toolUseId) s.pending.add(toolUseId);
        else s.permissionUnknown = true;
      }
    },
    permission(tool, id) {
      if (id) {
        s.pending.add(id);
        return;
      }
      // PermissionRequest has no tool_use_id in the native schema. Keep every matching
      // active call pending so an unrelated parallel tool cannot dismiss the prompt.
      const candidates = [...s.tools].filter(([, t]) => t === tool);
      if (!candidates.length) s.permissionUnknown = true;
      for (const [id] of candidates) s.pending.add(id);
    },
    finished(toolUseId) {
      if (toolUseId) {
        s.tools.delete(toolUseId);
        s.pending.delete(toolUseId);
      }
      if (!s.tools.size) s.permissionUnknown = false;
    },
    waiting: () => !!(s.pending.size || s.permissionUnknown),
  };
}

/** Native Codex lifecycle hooks register the root rollout for bounded metric reads. */
function codexHook(h: WorkerHandle<CodexState>, event: string, payload: unknown): boolean {
  const report = normalizeCodexHook(event, payload);
  if (!report) return false;
  const s = h.state;
  if (h.info.sessionId && report.sessionId !== h.info.sessionId && event !== 'SessionStart') return false;
  if (!s.turns.accept(report, h.info.status)) return false;
  return reduceLifecycle(h, report, {
    ended: codexOutcome(event),
    onSessionSwitch() {
      s.selection.reset();
      h.info.usage = undefined;
      s.turns = new CodexTurns();
      s.transcript = undefined;
      s.usage = new CodexUsageReader();
    },
    onReport() {
      s.selection.report(h.info, report);
      if (report.transcriptPath) s.transcript = report.transcriptPath;
      h.scheduleScan();
    },
    tools: tracker(s),
  });
}

export const codex: ProviderAdapter<CodexState, CodexSetup> = {
  id: 'codex',
  scrubEnv: ['CODEX_THREAD_ID', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE'],
  createState: () => ({ usage: new CodexUsageReader(), selection: new CodexSelection(), turns: new CodexTurns(), tools: new Map(), pending: new Set() }),
  prepare: ({ dataDir, mcpScript }) => ({ dataDir, mcpScript }),
  launch({ h, args, prompt, resumeSessionId, setup }) {
    // Resumed too: Codex resumes on whatever its config says now, not on the model the session ran on.
    const provider = h.info.provider;
    const environment = isCodexEnvironment(provider) ? provider : undefined;
    if (environment) {
      args.push(
        ...codexEnvironmentArgs(environment, true),
        '-c', 'sandbox_workspace_write.network_access=false',
      );
    }
    args = codexModelArgs(args, h.info.model, h.info.effort);
    args.push(...codexHookArgs(setup.hook ?? writeCodexHook(setup.dataDir!)), ...(setup.mcpScript ? codexMcpArgs(setup.mcpScript) : []), '--no-alt-screen');
    if (resumeSessionId) args.push('resume', resumeSessionId);
    if (prompt) args.push('--', prompt);
    tracker(h.state).clear();
    h.state.turns.finish();
    return {
      args,
      rotateToken: true,
      finishEnv: environment ? (env) => {
        prepareCodexWorker(environment, h.info.id, env);
      } : undefined,
    };
  },
  bootHint: 'Tracking unavailable. Open the terminal to check login and review Office hooks in /hooks',
  optionalTracking: true,
  canPaste: status => status !== 'starting' && status !== 'untracked' && status !== 'needs_input',
  exited(h) {
    h.state.pendingWatch = undefined;
    h.state.selection.close();
  },
  hook: { strictJson: true, handle: codexHook },
  usage: {
    persisted: true,
    scanOnExit: true,
    scan(h) {
      const { info, state: s } = h;
      if (!s.transcript || !s.home || !info.sessionId) return;
      const usage = s.usage.read(s.transcript, info.sessionId, s.home);
      const switched = s.selection.context(info, s.usage.context);
      // Recover a missed/oversized Stop or an error that Codex only reported in the
      // root rollout. Require the exact active hook turn, even after a host restart.
      const end = s.usage.end;
      if (h.running && end && end.turnId === s.turns.active && (info.status === 'working' || info.status === 'needs_input')) {
        tracker(s).clear();
        s.turns.finish();
        info.activity = undefined;
        h.setStatus(end.status);
        h.persist();
      }
      if (switched || (usage && JSON.stringify(usage) !== JSON.stringify(info.usage))) {
        if (usage) info.usage = usage;
        h.emit();
        h.persist();
      }
    },
    locate(h, cwd, env) {
      h.state.home = isCodexEnvironment(h.info.provider) ? codexWorkerHome(h.info.provider, h.info.id) : codexHome(cwd, env);
      // For both a launch and a host reattachment, locate runs just before the PTY is attached.
      if (isCodexEnvironment(h.info.provider)) {
        const ticket = h.state.pendingWatch = Symbol();
        queueMicrotask(() => {
          // Exiting, replacing or detaching a terminal invalidates its queued observer.
          if (ticket !== h.state.pendingWatch) return;
          h.state.pendingWatch = undefined;
          if (h.running) watchSelection(h);
        });
      }
    },
    save: (s) => ({ codexTranscript: s.transcript, codexActiveTurn: s.turns.active, codexModelPosition: s.selection.position }),
    restore(s, saved) {
      if (typeof saved.codexModelPosition === 'number' && Number.isSafeInteger(saved.codexModelPosition)) s.selection.position = saved.codexModelPosition;
      if (typeof saved.codexTranscript === 'string') s.transcript = saved.codexTranscript;
      if (typeof saved.codexActiveTurn === 'string' && saved.codexActiveTurn.length <= 160) s.turns.active = saved.codexActiveTurn;
    },
  },
};

function watchSelection(h: WorkerHandle<CodexState>) {
  if (!h.state.home) return;
  h.state.selection.watch(h.state.home, h.info, () => {
    if (h.running) {
      h.emit();
      h.persist();
    }
  });
}
