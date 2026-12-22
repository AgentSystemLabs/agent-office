import { randomBytes } from 'node:crypto';
import { isPermission, type CodexChoice } from '../shared/codex-office.js';
import { needsRecovery } from '../shared/status.js';
import { saveState } from './workers/state-file.js';
import { isCodexEnvironment } from '../shared/providers.js';
import { nativeEnabled } from './native/rpc.js';
import { safeDisplay } from './native/history.js';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isAgentProvider, type AgentChoice, type AgentEffort, type AgentProvider, type GhPull, type QueueState, type QueueTask, type WorkerInfo, type WorkerStatus } from '../shared/protocol.js';
import { DESK_BY_ID, SEATS, nextFreeSeat } from '../shared/layout.js';
import { validateWorkerEffort, validateWorkerModel } from './agents.js';
import { savedEffort, savedModel, takesEffort, takesModel } from '../shared/providers.js';
import { PROMPTS } from '../shared/prompts.js';

/** What the queue needs from the worker manager. Narrow on purpose, so a smoke test can fake it. */
export interface QueueWorkers {
  readonly defaultProvider: AgentProvider;
  /** What a task starts on when whoever queued it didn't pick (⚙️ Settings); the default provider without it. */
  readonly officeDefault?: AgentChoice;
  list(): WorkerInfo[];
  deskOccupied(deskId: string): boolean;
  /** How many rows the floor's back office is built out, for its desks (see WING). */
  wing?(): number;
  spawn(deskId: string, by: string, prompt: string, worktree: boolean, kind: 'agent', provider: AgentProvider, model?: string, effort?: AgentEffort, meeting?: undefined, owner?: string, repos?: never[], via?: undefined, codex?: CodexChoice, reservedId?: string): WorkerInfo | string;
  /** Resolves with a line about what became of the worker's worktree. */
  kill(id: string): Promise<{ note?: string; error?: string }>;
  /** Fetches what a new worktree starts from; undefined when there's nothing to wait for (see Worktrees.fetch). */
  fetchBase?(): Promise<void> | undefined;
}

export interface QueueEvents {
  update(state: QueueState): void;
  toast(text: string, level: 'info' | 'warn' | 'error'): void;
  /** Mark the issue as taken, on the board at once and on GitHub (as `owner`, when it's an account's task), which keeps it In progress. Resolves to an error message when it can't. */
  claimIssue(issue: number, owner?: string): Promise<string | undefined>;
  /** Ask GitHub for fresh pull requests, to pick up the one a worker just opened. */
  refreshGitHub(): void;
  /** Why no workers may be hired right now (today's budget is spent), if that's so. */
  hiringPaused(): string | undefined;
  /** How many more workers the office has room for under its worker limit (Infinity without one). */
  room?(): number;
  /** The last task on the queue just finished, done: nothing is left queued or running. */
  emptied(): void;
  /** What's added after a task that runs in its own worktree ('queue.worktree' in shared/prompts.ts); empty for nothing. */
  worktreeNote?(): string;
}

export const DEFAULT_MAX_WORKERS = 3;
const MAX_TASKS = 100;
const PUMP_MS = 10_000;
const SAVE_ERROR = 'Could not save the task queue. Check disk access.';
/** A worker in one of these states is finished with its task (and can make room for the next one). */
const FINISHED = new Set<WorkerStatus>(['done', 'exited', 'offline', 'failed', 'cancelled']);


/**
 * The 📋 task queue. Tasks (GitHub issues or free text) wait in order; whenever a desk is free and
 * fewer than `maxWorkers` of them are running, the next one is seated as a worktree worker. A running
 * task finishes when its worker ends its turn, stops, or is sent home. Finished workers stay at
 * their desks to be looked at, until the queue needs the desk for the next task.
 */
export class TaskQueue {
  private tasks: QueueTask[] = [];
  private maxWorkers = DEFAULT_MAX_WORKERS;
  private statePath: string;
  private timer: NodeJS.Timeout;
  private pumping = false;
  private storagePending = false;
  private again = false;
  /** Set on shutdown: the workers' exit events must not seat anyone into a dying office. */
  private stopped = false;
  private lastStatus = new Map<string, WorkerStatus>();

  constructor(
    dataDir: string,
    private workers: QueueWorkers,
    /** Seat workers in their own git worktree (only when the project is a git repo). */
    private useWorktree: boolean,
    private events: QueueEvents,
  ) {
    this.statePath = path.join(dataDir, 'queue.json');
    this.restore();
    this.timer = setInterval(() => this.pump(), PUMP_MS);
  }

  state(): QueueState {
    return { tasks: this.tasks.map((t) => ({ ...t })), maxWorkers: this.maxWorkers, ...(this.storagePending && { storagePending: true }) };
  }

  get limit(): number {
    return this.maxWorkers;
  }

  /** Queues a task. With no `provider`, it runs on the office's default worker, model and effort included. */
  /** Queues a task; `owner` is the account adding it, whose sign-ins its worker will run on. */
  add(prompt: string, by: string, title?: string, issue?: number, provider?: AgentProvider, model?: string, effort?: AgentEffort, owner?: string, permission?: QueueTask['permission']): string | undefined {
    if (provider === undefined) ({ provider, model, effort } = this.workers.officeDefault ?? { provider: this.workers.defaultProvider });
    if (!isAgentProvider(provider) || (provider === 'custom' && this.workers.defaultProvider !== 'custom')) return 'Unknown agent provider';
    if (permission !== undefined && (!isCodexEnvironment(provider) || !nativeEnabled() || !isPermission(permission) || String(permission) === 'full')) return 'Invalid Codex permission';
    if (nativeEnabled() && isCodexEnvironment(provider) && safeDisplay(prompt) !== prompt) return 'This prompt cannot be sent';
    const modelError = validateWorkerModel('agent', provider, model);
    if (modelError) return modelError;
    const effortError = validateWorkerEffort('agent', provider, effort);
    if (effortError) return effortError;
    const clean = prompt.replace(/\r\n?/g, '\n').trim();
    if (!clean) return 'Empty task';
    if (issue !== undefined && this.tasks.some((t) => t.issue === issue && t.status !== 'done')) return `Issue #${issue} is already on the queue`;
    if (this.tasks.filter((t) => t.status !== 'done').length >= MAX_TASKS) return `The queue is full (${MAX_TASKS} tasks)`;
    const task: QueueTask = {
      id: randomBytes(6).toString('hex'),
      provider,
      ...(permission && { permission }),
      model: takesModel(provider) ? model : undefined,
      effort: takesEffort(provider) ? effort : undefined,
      issue,
      title: (title?.trim() || firstLine(clean)).slice(0, 120),
      prompt: nativeEnabled() && isCodexEnvironment(provider) ? prompt : clean,
      addedBy: by,
      ...(owner ? { owner } : {}),
      addedAt: Date.now(),
      status: 'queued',
    };
    this.tasks.push(task);
    if (!this.persist()) {
      this.tasks.pop();
      this.events.update(this.state());
      return SAVE_ERROR;
    }
    this.events.update(this.state());
    this.pump();
    return undefined;
  }

  remove(taskId: string): string | undefined {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) return 'No such task';
    if (t.status === 'running') return `${t.workerName ?? 'Its worker'} is on it — send the worker home to stop it`;
    this.tasks.splice(this.tasks.indexOf(t), 1);
    this.changed();
    this.pump();
    return undefined;
  }

  /** Takes a closed issue's waiting task off the queue (a running one carries on). Returns whether there was one. */
  dropIssue(issue: number): boolean {
    const i = this.tasks.findIndex((t) => t.issue === issue && t.status === 'queued');
    if (i < 0) return false;
    this.tasks.splice(i, 1);
    this.changed();
    return true;
  }

  /** Moves a queued task one place up (-1) or down (+1) among the queued tasks. */
  move(taskId: string, delta: -1 | 1) {
    const queued = this.tasks.filter((t) => t.status === 'queued');
    const i = queued.findIndex((t) => t.id === taskId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= queued.length) return;
    const a = this.tasks.indexOf(queued[i]);
    const b = this.tasks.indexOf(queued[j]);
    [this.tasks[a], this.tasks[b]] = [this.tasks[b], this.tasks[a]];
    this.changed();
    this.pump();
  }

  /** Puts a finished task back at the end of the queue. */
  retry(taskId: string): string | undefined {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) return 'No such task';
    if (t.status !== 'done') return 'That task is still on the queue';
    if (t.issue !== undefined && this.tasks.some((x) => x !== t && x.issue === t.issue && x.status !== 'done')) return `Issue #${t.issue} is already on the queue`;
    const index = this.tasks.indexOf(t);
    this.tasks.splice(index, 1);
    const fresh: QueueTask = { id: t.id, provider: t.provider, permission: t.permission, model: t.model, effort: t.effort, issue: t.issue, title: t.title, prompt: t.prompt, addedBy: t.addedBy, owner: t.owner, addedAt: Date.now(), status: 'queued' };
    this.tasks.push(fresh);
    if (!this.persist()) {
      this.tasks.pop();
      this.tasks.splice(index,0,t);
      this.events.update(this.state());
      return SAVE_ERROR;
    }
    this.events.update(this.state());
    this.pump();
    return undefined;
  }

  /** Forgets the finished tasks. */
  clear() {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((t) => t.status !== 'done');
    if (this.tasks.length !== before) this.changed();
  }

  setLimit(n: number) {
    const v = Math.max(0, Math.min(SEATS.length, Math.floor(n)));
    if (!Number.isFinite(v) || v === this.maxWorkers) return;
    this.maxWorkers = v;
    this.changed();
    this.pump();
  }

  renameWorker(info: WorkerInfo) {
    const rows = this.tasks.filter(t => t.workerId === info.id && t.workerName !== info.name);
    for (const row of rows) row.workerName = info.name;
    if (rows.length) this.changed();
  }

  /** A worker changed. Cheap unless its status moved, which can free a slot or finish a task. */
  onWorker(info: WorkerInfo) {
    // It switched to a branch of its own (see Workers.syncBranch): its task's pull request comes from there.
    const branch = info.worktree?.branch;
    const moved = branch ? this.tasks.filter((t) => t.workerId === info.id && t.branch && t.branch !== branch) : [];
    for (const t of moved) t.branch = branch;
    const live = this.tasks.find(t => t.status === 'running' && t.workerId === info.id);
    const sync = !!live && !!info.native && (live.model !== info.model || live.effort !== info.effort);
    if (live && sync) { live.model = info.model; live.effort = info.effort; }
    if (moved.length || sync) this.changed();
    if (this.lastStatus.get(info.id) === info.status && !(live && info.native)) return;
    this.lastStatus.set(info.id, info.status);
    this.pump();
  }

  onWorkerGone(workerId: string) {
    this.lastStatus.delete(workerId);
    this.pump();
  }

  /** Fresh pull requests from GitHub: link each task to the PR that closes its issue (or came from its branch). */
  onPulls(pulls: GhPull[]) {
    let changed = false;
    for (const t of this.tasks) {
      if (t.status === 'queued') continue;
      const since = (t.startedAt ?? t.addedAt) - 60_000;
      const match = pulls
        .filter((p) => (t.branch && p.headRefName === t.branch) || (t.issue !== undefined && p.closes.includes(t.issue) && Date.parse(p.createdAt) >= since))
        .sort((a, b) => Number(b.headRefName === t.branch) - Number(a.headRefName === t.branch) || b.createdAt.localeCompare(a.createdAt))[0];
      if (!match) continue;
      const pr = { number: match.number, url: match.url, state: match.isDraft ? 'DRAFT' : match.state, title: match.title };
      if (t.pr && t.pr.number === pr.number && t.pr.state === pr.state && t.pr.title === pr.title) continue;
      t.pr = pr;
      changed = true;
    }
    if (changed) this.changed();
  }

  /** Finishes tasks whose worker stopped, then seats queued tasks while there's room. */
  pump() {
    if (this.stopped) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.again = false;
        this.reconcile();
        // A previous limit, reorder, deletion or dispatch may not yet be on disk.
        // Retry only the state write, never an unacknowledged job or a native turn.
        if (this.storagePending) {
          if (!this.persist()) break;
          this.events.update(this.state());
        }
        this.seat();
      } while (this.again);
    } finally {
      this.pumping = false;
    }
  }

  shutdown() {
    this.stopped = true;
    clearInterval(this.timer);
    if (this.storagePending) this.persist();
  }

  // ---------------------------------------------------------------------------

  private reconcile() {
    const byId = new Map(this.workers.list().map((w) => [w.id, w]));
    let changed = false;
    let done = false;
    for (const t of this.tasks) {
      if (t.status !== 'running' || !t.workerId) continue;
      const w = byId.get(t.workerId);
      // An unavailable connection is not a failed turn. The original, unsent instructions
      // remain assigned to this employee until explicitly continued or dismissed.
      if (w?.native && (w.native.interrupted || w.native.uncertain || w.native.phase === 'connecting' ||
          (w.native.paused && (w.native.phase !== 'connected' || w.native.lastOutcome !== w.status || w.status === 'done')))) continue;
      if (!w) this.finish(t, 'killed');
      else if (FINISHED.has(w.status)) {
        const outcome = w.status === 'done' || w.status === 'failed' || w.status === 'cancelled' ? w.status : 'exited';
        done = this.finish(t, outcome) || done;
      }
      else continue;
      changed = true;
    }
    if (!changed) return;
    this.changed();
    // A task finishing is what empties the queue; removing or clearing tasks doesn't count.
    if (done && this.tasks.every((t) => t.status === 'done')) this.events.emptied();
  }

  /** Returns whether the task got done (rather than stopping short). */
  private finish(t: QueueTask, outcome: NonNullable<QueueTask['outcome']>): boolean {
    t.status = 'done';
    t.outcome = outcome;
    t.finishedAt = Date.now();
    const who = t.workerName ?? 'Its worker';
    if (outcome === 'done') {
      this.events.toast(`📋 ${who} finished ${label(t)}`, 'info');
      // The worker most likely just opened the PR; go and link it.
      this.events.refreshGitHub();
    } else if (outcome === 'failed' || outcome === 'cancelled') {
      this.events.toast(`📋 ${who} · ${outcome === 'failed' ? 'Task failed' : 'Task cancelled'} · ${label(t)}`, outcome === 'failed' ? 'error' : 'warn');
    } else if (outcome === 'exited') this.events.toast(`📋 ${who} stopped before finishing ${label(t)} — requeue it from the queue board`, 'warn');
    return outcome === 'done';
  }

  /**
   * The queue's own tasks at work: the slots under its limit. Workers hired by hand, board agents and
   * meetings don't hold one, and nor does a worker left at its prompt after a restart; the office's
   * worker limit (`room`) is what caps everyone together.
   */
  private busy(): number {
    return this.tasks.filter((t) => t.status === 'running').length;
  }

  /** A free desk (in the back office too, as far as it's built), else a free bean bag. */
  private freeDesk(): string | undefined {
    return nextFreeSeat((id) => this.workers.deskOccupied(id), this.workers.wing?.() ?? 0)?.id;
  }

  /**
   * No desk or bean bag is free: send home a worker the queue hired whose task is finished (nobody
   * is looking at its terminal), and return its seat. Workers with a linked PR go first — their work
   * is delivered.
   */
  private recycleDesk(): string | undefined {
    const pick = this.recyclable();
    if (!pick) return undefined;
    const done = this.workers.kill(pick.w.id);
    if (this.workers.deskOccupied(pick.w.deskId)) return undefined;
    this.events.toast(`📋 ${pick.w.name} went home after ${label(pick.t)} to make room for the next task`, 'info');
    void done.then(({ note, error }) => {
      if (note) this.events.toast(note, 'info');
      if (error) this.events.toast(error, 'warn');
    });
    return pick.w.deskId;
  }

  /** The finished worker recycleDesk would send home, if there is one. */
  private recyclable(): { t: QueueTask; w: WorkerInfo } | undefined {
    const byId = new Map(this.workers.list().map((w) => [w.id, w]));
    return this.tasks
      .filter((t) => t.status === 'done' && t.workerId && byId.has(t.workerId))
      .map((t) => ({ t, w: byId.get(t.workerId!)! }))
      .filter(({ w }) => FINISHED.has(w.status) && !needsRecovery(w) && w.viewers.length === 0)
      .sort((a, b) => Number(!!b.t.pr) - Number(!!a.t.pr) || (a.t.finishedAt ?? 0) - (b.t.finishedAt ?? 0))[0];
  }

  private seat() {
    let changed = false;
    for (const t of this.tasks) {
      if (t.status !== 'queued') continue;
      if (this.busy() >= this.maxWorkers) break;
      // A spent budget holds the queue instead of failing every task; the pump seats them once hiring resumes.
      if (this.events.hiringPaused()) break;
      // So does an office at its worker limit (--max-workers), unless one of the queue's own finished
      // workers going home makes room. Over the limit (it was just lowered), it waits for people to send some home.
      const room = this.events.room?.() ?? Infinity;
      if (room < 0) break;
      const free = room > 0 ? this.freeDesk() : undefined;
      if (!free && !this.recyclable()) break;
      // Its worktree starts from what's on GitHub now, PRs merged since included: fetch that first,
      // and come back to seat it once it's in.
      const fetching = this.useWorktree ? this.workers.fetchBase?.() : undefined;
      if (fetching) {
        void fetching.then(() => this.pump());
        break;
      }
      // Persist the worker ID before the native worker can receive a prompt. If the
      // office crashes during hiring, restore can match the same desk or flag an interrupted
      // assignment. An unconfirmed handoff must never return to the auto-start queue.
      const native = nativeEnabled() && isCodexEnvironment(t.provider ?? this.workers.defaultProvider);
      if (native) {
        do { t.workerId = randomBytes(6).toString('hex'); } while (this.workers.list().some(w => w.id === t.workerId));
        t.status = 'running';
        t.startedAt = Date.now();
        if (!this.persist()) {
          t.status = 'queued';
          t.startedAt = t.workerId = undefined;
          this.events.update(this.state());
          break;
        }
      }
      const desk = free ?? this.recycleDesk();
      if (!desk) {
        if (native) { t.status = 'queued'; t.startedAt = t.workerId = undefined; this.changed(); }
        break;
      }
      const note = this.useWorktree ? this.events.worktreeNote?.() ?? PROMPTS['queue.worktree'].text : '';
      const r = this.workers.spawn(desk, `${t.addedBy} (queue)`, note ? `${t.prompt}\n\n${note}` : t.prompt, this.useWorktree, 'agent', t.provider ?? this.workers.defaultProvider, t.model, t.effort, undefined, t.owner, undefined, undefined, t.permission ? { permission: t.permission } : undefined, native ? t.workerId : undefined);
      changed = true;
      if (typeof r === 'string') {
        t.workerId = undefined;
        t.status = 'done';
        t.outcome = 'failed';
        t.error = r;
        t.finishedAt = Date.now();
        this.events.toast(`📋 Couldn't start ${label(t)}: ${r}`, 'error');
        continue;
      }
      t.status = 'running';
      t.workerId = r.id;
      t.workerName = r.name;
      t.branch = r.worktree?.branch;
      t.startedAt = Date.now();
      t.error = undefined;
      this.lastStatus.set(r.id, r.status);
      this.events.toast(`📋 ${r.name} sat down at ${DESK_BY_ID.get(desk)?.label ?? 'a desk'} to work on ${label(t)}`, 'info');
      if (t.issue !== undefined) {
        const issue = t.issue;
        void this.events.claimIssue(issue, t.owner).then((err) => {
          if (err) this.events.toast(`Couldn't assign issue #${issue} on GitHub: ${err}`, 'warn');
        });
      }
    }
    if (changed) this.changed();
  }

  private changed() {
    this.persist();
    this.events.update(this.state());
  }

  private persist() {
    try {
      saveState(this.statePath, { maxWorkers: this.maxWorkers, tasks: this.tasks });
      this.storagePending = false;
      return true;
    } catch {
      if (!this.storagePending) this.events.toast(SAVE_ERROR, 'error');
      this.storagePending = true;
      return false;
    }
  }

  private restore() {
    if (!existsSync(this.statePath)) return;
    try {
      const saved = JSON.parse(readFileSync(this.statePath, 'utf8')) as { maxWorkers?: number; tasks?: Partial<QueueTask>[] };
      if (typeof saved.maxWorkers === 'number' && Number.isFinite(saved.maxWorkers)) this.maxWorkers = Math.max(0, Math.min(SEATS.length, Math.floor(saved.maxWorkers)));
      if (!Array.isArray(saved.tasks)) throw new Error();
      const seen = new Set<string>();
      for (const s of saved.tasks) {
        if (!s || typeof s.id !== 'string' || !s.id || seen.has(s.id) || typeof s.prompt !== 'string' || typeof s.title !== 'string' ||
            (s.provider !== undefined && !isAgentProvider(s.provider)) ||
            (s.status !== undefined && !['running', 'done', 'queued'].includes(s.status)) ||
            (s.permission !== undefined && (!isPermission(s.permission) || String(s.permission) === 'full' || !isCodexEnvironment(s.provider)))) throw new Error();
        seen.add(s.id);
        const provider = isAgentProvider(s.provider) ? s.provider : this.workers.defaultProvider;
        const t: QueueTask = {
          id: s.id,
          provider,
          permission: isPermission(s.permission) && String(s.permission) !== 'full' ? s.permission : undefined,
          model: savedModel(provider, s.model),
          effort: savedEffort(provider, s.effort),
          issue: typeof s.issue === 'number' ? s.issue : undefined,
          title: s.title,
          prompt: s.prompt,
          addedBy: s.addedBy ?? '?',
          owner: typeof s.owner === 'string' && s.owner ? s.owner : undefined,
          addedAt: s.addedAt ?? Date.now(),
          status: s.status === 'running' || s.status === 'done' ? s.status : 'queued',
          workerId: s.workerId,
          workerName: s.workerName,
          branch: s.branch,
          startedAt: s.startedAt,
          finishedAt: s.finishedAt,
          outcome: s.outcome,
          error: s.error,
          pr: s.pr,
        };
        // Native desks reconcile their last real turn after reconnecting.
        const worker = t.workerId ? this.workers.list().find(w => w.id === t.workerId) : undefined;
        if (worker) t.workerName = worker.name;
        const assigned = t.status === 'running' && worker?.native && worker.provider === provider;
        if (assigned) t.branch ??= worker.worktree?.branch;
        if (t.status === 'running' && !assigned) {
          t.status = 'done';
          t.outcome = 'exited';
          t.finishedAt = Date.now();
          t.error = 'The office restarted while it was running';
        }
        this.tasks.push(t);
      }
    } catch {
      throw new Error('無法載入 queue.json，原檔已保留。請先檢查佇列格式。');
    }
  }
}

function label(t: QueueTask): string {
  return t.issue !== undefined ? `#${t.issue}` : `“${t.title.length > 40 ? `${t.title.slice(0, 39)}…` : t.title}”`;
}

function firstLine(s: string): string {
  return s.split('\n')[0].trim();
}
