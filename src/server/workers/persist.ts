// workers.json: every worker as the office last saw it, to pick them all back up after a restart.
import { isPermission, isThreadId, type NativeInfo } from '../../shared/codex-office.js';
import { isCodexEnvironment } from '../../shared/providers.js';
import { nativeEnabled } from '../native/rpc.js';
import { jobOf } from '../../shared/worker-profile.js';
import { restoredJob } from './profiles.js';
import { saveState } from './state-file.js';
import { existsSync, readFileSync } from 'node:fs';
import type { AgentProvider, WorkerInfo, WorkerStatus, WorkerTask } from '../../shared/protocol.js';
import { DESK_BY_ID } from '../../shared/layout.js';
import { isAgentProvider, savedEffort, savedModel } from '../../shared/providers.js';
import { providerAdapter } from '../providers/index.js';
import { reportedUsage } from '../reported-usage.js';
import { restoreTracker, trackerUsage } from '../usage.js';
import { workedMs } from './clock.js';
import { midTurn } from './lifecycle.js';
import type { Worker } from './types.js';
import { COLORS, newWorker } from './worker.js';
import { validRepos } from './worktree.js';

/** What a worker with a live terminal can be doing. */
const RUNNING = new Set<unknown>(['starting', 'untracked', 'idle', 'working', 'done', 'needs_input', 'failed', 'cancelled'] satisfies WorkerStatus[]);

/** Saves every worker; `stopping`: the office is closing for good, so nobody is in the middle of anything. */
export function saveWorkers(file: string, workers: Iterable<Worker>, stopping: boolean) {
  const saved = [...workers].map(({ info, owner, tracker, state, hookToken, pty, bootBlocked, interrupted, nativeQueue, releasing }) => ({
    id: info.id,
    owner,
    kind: info.kind,
    provider: info.provider,
    model: info.model,
    effort: info.effort,
    deskId: info.deskId,
    name: info.name,
    ...jobOf(info),
    profileRevision: info.profileRevision,
    color: info.color,
    createdBy: info.createdBy,
    createdAt: info.createdAt,
    prompt: info.prompt,
    worktree: info.worktree,
    repos: info.repos,
    title: info.title,
    sessionId: info.native?.draft ? undefined : info.sessionId,
    native: info.native && {
      permission: info.native.permission === 'full' ? 'read-only' : info.native.permission,
      cwd: info.native.cwd, draft: info.native.draft && !info.native.lastTurn || undefined,
      phase: releasing || info.native.phase === 'released' ? 'released' : info.native.phase === 'unavailable' ? 'unavailable' : undefined,
      problem: info.native.phase === 'unavailable' ? savedIssue(info.native.problem) : undefined,
      previousSession: info.native.previousSession,
      lastTurn: info.native.lastTurn, lastOutcome: info.native.lastOutcome,
      uncertain: info.native.uncertain || undefined, paused: info.native.paused || undefined,
      interrupted: !!info.native.interrupted || midTurn({ info, bootBlocked }),
    },
    nativeQueue: info.native && nativeQueue?.length ? nativeQueue : undefined,
    activity: info.activity,
    task: info.task,
    pr: info.pr,
    pastPrs: info.pastPrs,
    meeting: info.meeting,
    workedMs: workedMs(info),
    tracker: info.kind === 'agent' ? tracker : undefined,
    usage: providerAdapter(info.provider)?.usage?.persisted ? info.usage : undefined,
    ...providerAdapter(info.provider)?.usage?.save?.(state),
    // A terminal still running in the host, to pick back up after a restart. Its hooks keep the token.
    hookToken: info.native ? undefined : hookToken,
    pty: pty?.id ? { id: pty.id, status: info.status, acked: info.acked, waitingSince: info.waitingSince } : undefined,
    // In the middle of something: if its terminal doesn't make it through a restart, it carries on after.
    midTurn: !stopping && (!!interrupted || midTurn({ info, bootBlocked })),
  }));
  try {
    saveState(file, saved);
    return true;
  } catch {
    return false;
  }
}

/** Takes back the workers saved in `file` into `workers`, each at its desk (while it is free), all of them offline. */
export function restoreWorkers(file: string, workers: Map<string, Worker>, defaultProvider: AgentProvider, deskOccupied: (deskId: string) => boolean) {
  if (!existsSync(file)) return;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as (Partial<WorkerInfo> & { owner?: unknown; tracker?: unknown; hookToken?: unknown; pty?: any; midTurn?: unknown } & Record<string, unknown>)[];
    if (!Array.isArray(saved)) throw new Error();
    for (const s of saved) {
      // Refuse a lossy migration. Unknown records, duplicate IDs or seats must be recovered
      // explicitly, never dropped on the next save. Old versions omit kind/provider.
      if (!s || typeof s.id !== 'string' || !/^[\w-]{1,64}$/.test(s.id) || workers.has(s.id) ||
          !s.deskId || !DESK_BY_ID.has(s.deskId) || deskOccupied(s.deskId) ||
          (s.kind !== undefined && s.kind !== 'agent' && s.kind !== 'shell') ||
          (s.provider !== undefined && !isAgentProvider(s.provider)) ||
          (s.native !== undefined && (!s.native || typeof s.native !== 'object' || !isCodexEnvironment(s.provider)))) throw new Error();
      const tracker = restoreTracker(s.tracker);
      const provider = s.kind === 'shell'
        ? undefined
        : isAgentProvider(s.provider)
          ? s.provider
          : tracker.transcript
            ? 'claude'
            : defaultProvider;
      const usage = providerAdapter(provider)?.usage;
      const native = isCodexEnvironment(provider) && (s.native || nativeEnabled()) ? restoreNative(s.native, s.midTurn) : undefined;
      if (native && ((s.sessionId !== undefined && !isThreadId(s.sessionId)) ||
          (s.nativeQueue !== undefined && (!Array.isArray(s.nativeQueue) || s.nativeQueue.length > 21 ||
            s.nativeQueue.some(text => typeof text !== 'string' || !text.trim() || text.length > 100000))))) throw new Error();
      const info: WorkerInfo = {
        id: s.id,
        kind: s.kind === 'shell' ? 'shell' : 'agent',
        provider,
        ...(native && { native }),
        model: savedModel(provider, s.model),
        effort: savedEffort(provider, s.effort),
        deskId: s.deskId,
        name: s.name ?? 'Worker',
        ...restoredJob(s),
        color: s.color ?? COLORS[0],
        status: native?.phase === 'unavailable' ? 'failed' : 'offline',
        acked: true,
        createdBy: s.createdBy ?? '?',
        createdAt: s.createdAt ?? Date.now(),
        prompt: s.prompt,
        worktree: s.worktree,
        repos: s.worktree ? validRepos(s.repos) : undefined,
        title: s.title,
        sessionId: s.sessionId,
        activity: s.activity,
        task: validTask(s.task),
        pr: s.pr && typeof s.pr.number === 'number' && typeof s.pr.url === 'string' ? { number: s.pr.number, url: s.pr.url } : undefined,
        pastPrs: Array.isArray(s.pastPrs) && s.pastPrs.every((n: unknown) => typeof n === 'number') && s.pastPrs.length ? s.pastPrs : undefined,
        usage: usage?.persisted ? reportedUsage(s.usage) : usage?.transcript && tracker.transcript ? trackerUsage(tracker) : undefined,
        cols: 100,
        rows: 30,
        viewers: [],
        viewerIds: [],
        meeting: typeof s.meeting === 'string' && DESK_BY_ID.get(s.deskId)?.room ? s.meeting : undefined,
        workedMs: typeof s.workedMs === 'number' && Number.isFinite(s.workedMs) && s.workedMs > 0 ? s.workedMs : undefined,
      };
      const w = newWorker(info, tracker, typeof s.hookToken === 'string' && s.hookToken ? s.hookToken : undefined);
      if (typeof s.owner === 'string' && s.owner) w.owner = s.owner;
      usage?.restore?.(w.state, s);
      w.screenDirty = false;
      if (typeof s.pty?.id === 'string') {
        const status: WorkerStatus = RUNNING.has(s.pty.status) ? s.pty.status : 'idle';
        w.saved = { ptyId: s.pty.id, status, acked: s.pty.acked !== false, waitingSince: typeof s.pty.waitingSince === 'number' ? s.pty.waitingSince : undefined };
      }
      // Mid-turn as the office went down: cut off, unless its terminal is picked back up still
      // running (adopt). An office from before midTurn only said so for a terminal in the host.
      w.interrupted = typeof s.midTurn === 'boolean' ? s.midTurn : s.pty?.status === 'working' || s.pty?.status === 'needs_input';
      if (native && Array.isArray(s.nativeQueue)) {
        w.nativeQueue = s.nativeQueue.slice();
        native.queued = w.nativeQueue.length;
        // A crash can fall between queuing a prompt and the preflight check. Do not replay it.
        if (native.queued) native.paused = true;
      }
      if (info.prompt) w.prompts = [info.prompt.replace(/\s+/g, ' ').trim()];
      workers.set(info.id, w);
    }
  } catch {
    // Do not overwrite unparseable employee data with an empty office.
    throw new Error('無法載入 workers.json，原檔已保留。請先檢查檔案格式。');
  }
}

function validTask(t: unknown): WorkerTask | undefined {
  const v = t as Partial<WorkerTask> | undefined;
  return typeof v?.name === 'string' && typeof v.summary === 'string' ? { name: v.name, summary: v.summary } : undefined;
}

/** Only finite problem codes cross a restart. Never save raw permission or RPC content. */
function savedIssue(code?: string) {
  return code && ['occupied','permission','unsafe','model','effort','profile','missing','connection','closed','cwd','session',
    'encrypted','limit','login','timeout','protocol','unsupported','storage','review','uncertain','disabled'].includes(code) ? code : 'connection';
}

function restoreNative(value?: NativeInfo, midTurn?: unknown): NativeInfo {
  const outcome = value?.lastOutcome;
  const permission = value?.permission;
  return {
    permission: isPermission(permission) && permission !== 'full' ? permission : permission === undefined ? 'inherit' : 'read-only',
    cwd: typeof value?.cwd === 'string' ? value.cwd : undefined,
    ...(value?.draft === true && value.phase === 'released' && !value.lastTurn && {draft:true}),
    previousSession: isThreadId(value?.previousSession) ? value.previousSession : undefined,
    lastTurn: isThreadId(value?.lastTurn) ? value.lastTurn : undefined,
    lastOutcome: outcome === 'done' || outcome === 'failed' || outcome === 'cancelled' ? outcome : undefined,
    uncertain: value?.uncertain === true, paused: value?.paused === true,
    interrupted: value?.interrupted === true || value?.uncertain === true || midTurn === true,
    phase: value?.phase === 'released' ? 'released' : value?.phase === 'unavailable' ? 'unavailable' : 'connecting',
    ...(value?.phase === 'unavailable' && { problem: savedIssue(value.problem) }),
  };
}
