import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isAgentEffort, isValidCodexModel, type AgentEffort, type CodexEnvironment } from '../../shared/providers.js';
import { isPermission, isThreadId, type OfficeCommand, type PermissionMode, type EffectivePermission } from '../../shared/codex-office.js';
import { type Worker, type WorkerContext } from '../workers/types.js';
import type { HeadlessTerminal } from '../workers/terminal.js';
import { checkSelection } from './catalogue.js';
import { NativeTeam, teamContext } from './team.js';
import { NativeEvents, turnStatus } from './events.js';
import { claim, inspectSession, safeDisplay, workingFolder } from './history.js';
import { effective, hookStatus, inheritedSettings, permissionArgs, requirePolicy, samePolicy, verifyWorkspace } from './permissions.js';
import { describeError, nativeId, OfficeError, openNative, type Json, type Rpc, type RpcId } from './rpc.js';

type Change = Extract<OfficeCommand, { action: 'settings' }>;
const sameDir = (a: string, b: string) => path.relative(a, b) === '';

/** A single native thread per desk. App-server owns the provider's login, history and native reviews.
 * All requests are allowlisted here. The browser cannot issue arbitrary RPCs. */
export class NativeDesk extends NativeEvents {
  readonly team = new NativeTeam();
  get teamTurn() {
    return this.live && !this.closed && this.native.phase === 'connected' && !this.reviews.size && !this.native.changing
      ? this.active : undefined;
  }
  private rpc?: Rpc;
  private release?: () => void;
  private closed = false;
  private confirmedFull = false;
  private timer?: NodeJS.Timeout;
  private checking = false;
  private preflight = false;
  private expected?: { permission: PermissionMode; confirmed: boolean; inherited?: EffectivePermission; done: () => void };
  private connectedThread?: string;
  private pausedView?: { key: string; text: string }[];
  private early?: { method: string; params: Json; id?: RpcId }[];

  constructor(ctx: WorkerContext, worker: Worker, term: HeadlessTerminal, provider: CodexEnvironment,
    private project: string, private connect: typeof openNative = openNative) {
    super(ctx, worker, term, provider);
  }

  private ensure() {
    if (this.closed || !this.live) throw new OfficeError('closed');
  }

  async start(prompt?: string, confirmFull = false) {
    const { info, native, provider } = this;
    this.confirmedFull = native.permission === 'full' && confirmFull;
    native.effective = native.hooks = native.problem = undefined;
    native.phase = 'connecting';
    native.confirmed = native.changing = false;
    native.pending = 0;
    native.activityCode = undefined;
    if (prompt) this.queue.push(prompt);
    this.update('starting');
    try {
      const id = info.sessionId;
      if (id) this.release = await claim(id);
      this.ensure();
      const rpc = this.rpc = await this.connect(provider);
      this.ensure();
      rpc.disconnected = () => this.fail('connection');
      rpc.event = (method, p, id) => this.event(method, p, id);
      const previous = id ? await inspectSession(rpc, provider, id) : undefined;
      const savedDir = previous?.cwd;
      const dataRoot = process.env.AGENT_OFFICE_DATA_ROOT;
      const inherited = savedDir && (!dataRoot || !sameDir(savedDir, dataRoot)) ? savedDir : undefined;
      const cwd = workingFolder(this.project, info.id, native.cwd || (info.worktree ? undefined : inherited), !!info.worktree);
      native.cwd = cwd;
      const defaults = id && native.permission === 'inherit' ? await inheritedSettings(rpc, provider, cwd, id, true) : undefined;
      const policy = defaults?.args ?? await permissionArgs(rpc, provider, native.permission, this.confirmedFull);
      const model = info.model ?? (isValidCodexModel(previous?.model) ? previous?.model : undefined);
      const effort = info.effort ?? (!info.model && isAgentEffort(previous?.reasoningEffort) ? previous.reasoningEffort : undefined);
      if (info.effort) await checkSelection(rpc, provider, model, info.effort);
      // A desktop client may have taken over while we sampled permissions or models.
      if (id && previous) {
        const current = await inspectSession(rpc, provider, id);
        if (!sameDir(current.cwd, previous.cwd) || current.updatedAt !== previous.updatedAt) throw new OfficeError('occupied');
      }
      this.ensure();
      const args = {
        cwd, runtimeWorkspaceRoots: [cwd], modelProvider: nativeId(provider), ...policy, model,
        // Release the native process lock as soon as the last subscriber leaves.
        config: { thread_unload_delay_secs: 0, ...this.team.config(this.ctx.officeUrl, info.id), ...(effort && { model_reasoning_effort: effort }) },
      };
      const result = id
        ? await rpc.request('thread/resume', { threadId: id, excludeTurns: true, ...args })
        : await rpc.request('thread/start', { ...args, allowProviderModelFallback: false, threadSource: 'agent-office' });
      const thread = result.thread;
      if (!isThreadId(thread?.id) || (id && thread.id !== id) || thread.parentThreadId || thread.modelProvider !== nativeId(provider)) throw new OfficeError('profile');
      this.connectedThread = thread.id;
      this.ensure();
      if (!id) this.release = await claim(thread.id);
      this.ensure();
      info.sessionId = thread.id;
      native.draft = !id;
      if (thread.status?.type === 'active' || thread.canAcceptDirectInput === false) throw new OfficeError('occupied');
      this.readSettings(result, native.permission, this.confirmedFull, defaults?.expected);
      if (model && info.model !== model) throw new OfficeError('model');
      if (effort && info.effort !== effort) throw new OfficeError('effort');
      if (id) await this.restoreTurn(rpc, id);
      this.ensure();
      native.hooks = await hookStatus(rpc, thread.id).catch(() => undefined);
      this.ensure();
      native.phase = 'connected';
      info.activity = undefined;
      this.output('\n◆ ' + (provider === 'codex-plus' ? 'Codex Plus' : 'Codex 飛魚') + '  ·  ' + info.model + '  ·  ' + cwd + '\n');
      this.update(this.queue.length && !native.interrupted && !native.paused ? 'starting' : native.lastOutcome ?? 'idle');
      this.timer = setInterval(() => void this.check(), 5500);
      this.timer.unref();
      if (!native.interrupted) this.pump();
    } catch (err) {
      if (!this.closed) this.fail(describeError(err));
      else this.detach();
    }
  }

  /** Reconcile only the newest header. Do not resend completed prompts, replay decisions or
   * pull historical conversations into a shared terminal. */
  private async restoreTurn(rpc: Rpc, threadId: string) {
    const last = await this.latest(rpc, threadId);
    if (!last) return;
    if (last.status === 'inProgress') throw new OfficeError('occupied');
    const outcome = turnStatus(last.status);
    if (outcome && isThreadId(last.id)) {
      this.native.lastOutcome = outcome;
      if (outcome === 'failed') this.native.problem = describeError(last.error,'turn');
      if (!this.native.uncertain && last.id === this.native.lastTurn && outcome === 'done') this.native.interrupted = false;
      if (this.native.interrupted && last.id !== this.native.lastTurn) this.native.uncertain = true;
      this.native.lastTurn = last.id;
      this.remember(last.id);
    }
  }

  private async latest(rpc: Rpc, threadId: string) {
    const turns = await rpc.request('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded', deferImages: true });
    if (!Array.isArray(turns.data)) throw new OfficeError('protocol');
    return turns.data[0] as Json | undefined;
  }

  /** A missed completion can be recovered by exact turn id, never by interpreting TUI text. */
  private async check() {
    if (!this.active || !this.rpc || this.closed || this.checking || !this.connectedThread) return;
    this.checking = true;
    const active = this.active;
    try {
      const last = await this.latest(this.rpc, this.connectedThread);
      if (this.live && !this.closed && last?.id === active && this.active === active && turnStatus(last.status)) {
        this.finish(last);
        if (last.status === 'completed') this.pump();
      }
    } catch { /* Disconnect handling owns a broken transport. */ }
    finally { this.checking = false; }
  }

  private readSettings(data: Json, mode: PermissionMode, confirmed: boolean, resumed?: EffectivePermission) {
    if (data.modelProvider !== nativeId(this.provider)) throw new OfficeError('profile');
    if (typeof data.cwd !== 'string' || !sameDir(data.cwd, this.native.cwd!)) throw new OfficeError('cwd');
    verifyWorkspace(data, this.native.cwd!);
    const p = effective(data);
    requirePolicy(p, mode, confirmed);
    // An inherited profile is sampled from this exact home and folder. A simultaneous
    // external change must not slip through while a model or permission update is pending.
    const expected = resumed ?? (this.expected ? this.expected.inherited : this.native.effective);
    if (expected && !samePolicy(expected, p)) throw new OfficeError('permission');
    const effort = data.effort ?? data.reasoningEffort;
    if (!isValidCodexModel(data.model)) throw new OfficeError('model');
    if (data.model !== this.info.model || effort !== this.info.effort) this.native.confirmed = false;
    this.native.effective = p;
    this.native.permission = mode;
    this.confirmedFull = mode === 'full' && confirmed;
    this.info.model = data.model;
    this.info.effort = isAgentEffort(effort) ? effort : undefined;
    if (this.info.usage) this.info.usage.model = data.model;
  }

  private event(method: string, params: Json, id?: RpcId) {
    if (!this.live || this.closed || !this.connectedThread || params.threadId !== this.connectedThread) return;
    try {
      if (method === 'thread/settings/updated') {
        const waiting = this.expected;
        this.readSettings(params.threadSettings, waiting?.permission ?? this.native.permission, waiting?.confirmed ?? this.confirmedFull);
        this.update();
        waiting?.done();
      } else if (method === 'thread/closed' || method === 'thread/archived') this.fail('closed');
      else {
        // An event can beat the turn/start reply. Buffer control events until the reply
        // identifies our turn. Never approve, interrupt or display a different client's turn.
        if (this.early) {
          if (method.endsWith('/delta')) return;
          if (this.early.length >= 512) throw new OfficeError('protocol');
          this.early.push({ method, params, id });
          return;
        }
        const finished = this.active && method === 'turn/completed' && params.turn?.id === this.active;
        this.onTurn(method, params, id);
        if (finished && this.native.lastOutcome === 'done') this.pump();
      }
    } catch (err) { this.fail(describeError(err, 'protocol')); }
  }

  prompt(text: string) {
    if (this.closed || !this.live || !this.rpc || this.native.phase !== 'connected') return 'Reconnect the worker first';
    if (this.native.changing || this.native.interrupted || this.native.paused || this.reviews.size) return 'Open the terminal to review the current request';
    if (this.queue.length >= 20) return 'The worker message queue is full';
    if (!text.trim() || text.length > 20000 || safeDisplay(text) !== text) return 'This prompt cannot be sent';
    this.queue.push(text);
    if (!this.update()) {
      this.queue.pop();
      this.native.queued = this.queue.length;
      this.ctx.emit(this.worker);
      return 'Could not save worker progress. Check disk access.';
    }
    this.pump();
  }

  private pump() {
    if (this.active || this.sending || this.preflight || !this.queue.length || this.native.interrupted || this.native.paused || this.native.changing || this.closed || !this.live) return;
    void this.submit();
  }

  /** The application server can steer a turn already in progress. Check the current native
   * header just before sending. Drafts have no rollout yet, so they only support thread/read. */
  private async verifyIdle(rpc: Rpc, threadId: string) {
    if (this.native.lastTurn && !this.native.draft) {
      const last = await this.latest(rpc, threadId);
      if (!last || last.id !== this.native.lastTurn || !turnStatus(last.status)) throw new OfficeError('occupied');
    }
    const { thread } = await rpc.request('thread/read', { threadId, includeTurns: false });
    this.ensure();
    if (thread?.id !== threadId || thread.modelProvider !== nativeId(this.provider)) throw new OfficeError('profile');
    if (thread.status?.type !== 'idle' || thread.canAcceptDirectInput !== true || thread.attachedToThreadId || thread.parentThreadId) throw new OfficeError('occupied');
    if (typeof thread.cwd !== 'string' || !sameDir(thread.cwd, this.native.cwd!)) throw new OfficeError('cwd');
    verifyWorkspace(thread, this.native.cwd!);
    if (thread.model && thread.model !== this.info.model) throw new OfficeError('model');
    if (thread.reasoningEffort && this.info.effort && thread.reasoningEffort !== this.info.effort) throw new OfficeError('effort');
  }

  private async submit(continuing = false) {
    const { native, info, rpc } = this;
    if (!rpc || !this.connectedThread || !native.effective) return;
    this.preflight = true;
    try {
      await this.verifyIdle(rpc, this.connectedThread);
      this.ensure();
    } catch (err) {
      if (!this.closed) this.fail(describeError(err));
      return;
    } finally { this.preflight = false; }
    this.sending = true;
    const text = continuing
      ? '辦公室重新啟動。請先核對前次進度，接續尚未完成的工作。已完成的操作請勿重做，所需權限請重新申請。'
      : this.queue.shift()!;
    const draft = native.draft;
    try {
      requirePolicy(native.effective, native.permission, this.confirmedFull);
      if (safeDisplay(text) !== text) throw new OfficeError('sensitive');
      // From here on an unknown delivery must never be replaced by a fresh conversation.
      native.draft = false;
      native.uncertain = true;
      native.activityCode = undefined;
      if (!continuing) {
        this.ctx.notePrompt(this.worker, text);
        info.prompt = text;
      }
      native.interrupted = native.paused = false;
      info.activity = text.slice(0, 80);
      native.problem = undefined;
      // Store the uncertain-delivery marker before the RPC. If the disk is unavailable
      // no message may leave this office, even during a restart or an explicit continuation.
      if (!this.update('working')) {
        if (!continuing) this.queue.unshift(text);
        native.interrupted = continuing;
        native.paused = this.queue.length > 0;
        native.problem = 'storage';
        native.uncertain = false;
        native.draft = draft;
        info.activity = undefined;
        this.update('failed');
        return;
      }
      this.output('\n› ' + text + '\n');
      this.early = [];
      const result = await rpc.request('turn/start', {
        threadId: this.connectedThread, input: [{ type: 'text', text, text_elements: [] }],
        additionalContext: teamContext(info), model: info.model, effort: info.effort,
      });
      this.ensure();
      if (!isThreadId(result.turn?.id)) throw new OfficeError('protocol');
      const early = this.early;
      this.early = undefined;
      if (early.some(e => e.method === 'turn/started' && e.params.turn?.id !== result.turn.id && !this.ended.has(e.params.turn?.id))) throw new OfficeError('occupied');
      this.started(result.turn.id);
      for (const e of early) this.event(e.method, e.params, e.id);
      this.ensure();
      if (turnStatus(result.turn.status)) this.finish(result.turn);
    } catch (err) {
      if (!this.closed) {
        const code = describeError(err, 'turn');
        if (this.active || ['timeout', 'connection', 'protocol', 'occupied'].includes(code)) this.fail(code);
        else {
          info.activity = undefined;
          native.uncertain = false;
          native.draft = draft;
          native.paused = this.queue.length > 0;
          native.problem = code;
          native.lastOutcome = 'failed';
          this.update('failed');
        }
      }
    } finally {
      this.early = undefined;
      this.sending = false;
      if (native.lastOutcome === 'done') this.pump();
    }
  }

  /** Only explicitly paused, unsent work. The view is requested by the local administrator,
   * never broadcast to the floor. A previous browser view cannot remove a later instruction. */
  pausedItems() {
    this.ensure();
    if (!this.native.paused || this.native.changing || this.active || this.sending || this.preflight) throw new OfficeError('busy');
    this.pausedView = this.queue.map(text => ({ key: randomUUID(), text }));
    return this.pausedView.map(({key, text}) => ({key, text: safeDisplay(text)}));
  }

  private discard(key: string, checked: boolean) {
    const view = this.pausedView;
    this.pausedView = undefined;
    const index = view?.findIndex(row => row.key === key) ?? -1;
    if (checked !== true || !this.native.paused || !view || index < 0 || view.length !== this.queue.length ||
        view.some((row,i) => row.text !== this.queue[i])) throw new OfficeError('expired');
    const [text] = this.queue.splice(index,1);
    this.native.queued = this.queue.length;
    this.native.paused = this.queue.length > 0;
    if (this.ctx.persist() === false) {
      this.queue.splice(index,0,text);
      this.native.paused = true;
      this.native.queued = this.queue.length;
      throw new OfficeError('storage');
    }
    if (this.native.problem === 'storage') this.native.problem = undefined;
    if (!this.native.paused && !this.native.interrupted && !this.native.lastTurn) {
      this.native.lastOutcome = 'cancelled';
      this.update('cancelled');
    } else this.ctx.emit(this.worker);
  }

  private savePause(paused: boolean) {
    const n = this.native;
    const before = { uncertain: n.uncertain, interrupted: n.interrupted, paused: n.paused };
    n.uncertain = n.interrupted = false;
    n.paused = paused;
    if (this.ctx.persist() === false) {
      Object.assign(n, before);
      throw new OfficeError('storage');
    }
    this.ctx.emit(this.worker);
  }

  async command(msg: OfficeCommand) {
    this.ensure();
    if (!this.rpc || !this.connectedThread || this.native.phase !== 'connected') throw new OfficeError('connection');
    if (msg.action === 'review') {
      if (!this.active) throw new OfficeError('expired');
      this.reviews.reply(this.rpc, msg);
      return this.pendingChanged();
    }
    if (msg.action === 'cancel') {
      if (!this.active) throw new OfficeError('idle');
      return void await this.rpc.request('turn/interrupt', { threadId: this.connectedThread, turnId: this.active });
    }
    if (this.active || this.sending || this.preflight || this.native.changing) throw new OfficeError('busy');
    if (msg.action === 'settings') return this.change(msg);
    if (msg.action === 'discard') return this.discard(msg.key, msg.checked);
    if (msg.action === 'acknowledge') {
      if (!this.native.uncertain && !this.native.interrupted) throw new OfficeError('idle');
      this.savePause(this.queue.length > 0);
      return;
    }
    if (msg.action === 'continue') {
      if (this.native.uncertain) throw new OfficeError('uncertain');
      this.pausedView = undefined;
      if (!this.native.interrupted && !this.queue.length) throw new OfficeError('idle');
      if (this.native.interrupted && this.native.lastTurn && this.native.lastOutcome !== 'done') {
        return void this.submit(true);
      }
      this.savePause(false);
      return this.pump();
    }
    if (msg.action !== 'release') throw new OfficeError('protocol');
    // Native resume can retain a grant. Lower a confirmed full profile before a voluntary
    // handoff, and wait for verification before advertising it as released.
    if (this.native.permission === 'full' && !this.native.draft) {
      await this.change({ action: 'settings', worker: this.info.id, permission: 'read-only', model: this.info.model, effort: this.info.effort });
      this.ensure();
      if (this.native.effective?.sandbox !== 'readOnly') throw new OfficeError('permission');
    }
    this.native.changing = true;
    this.worker.releasing = true;
    try {
      if (!this.update()) throw new OfficeError('storage');
      const result = await this.rpc.request('thread/unsubscribe', { threadId: this.connectedThread });
      if (!['unsubscribed', 'notLoaded'].includes(result.status)) throw new OfficeError('occupied');
      this.connectedThread = undefined;
      if (this.native.draft) this.info.sessionId = undefined;
      this.native.phase = 'released';
      if (this.native.permission === 'full') this.native.permission = 'read-only';
      this.native.effective = this.native.problem = this.info.activity = undefined;
      this.native.changing = false;
      this.update('offline');
      this.worker.native = undefined;
      this.close();
    } finally {
      this.worker.releasing = false;
      this.native.changing = false;
      this.update();
    }
  }

  private async change(msg: Change) {
    const rpc = this.rpc!;
    if (!isPermission(msg.permission) || (msg.permission === 'full' && msg.confirmFull !== true)) throw new OfficeError('permission');
    this.native.changing = true;
    this.update();
    let timer: NodeJS.Timeout | undefined;
    try {
      await checkSelection(rpc, this.provider, msg.model, msg.effort);
      const inherited = msg.permission === 'inherit' ? await inheritedSettings(rpc, this.provider, this.native.cwd!, this.connectedThread!) : undefined;
      const policy: Json = inherited?.args ?? await permissionArgs(rpc, this.provider, msg.permission, msg.confirmFull === true);
      this.ensure();
      try {
        await this.verifyIdle(rpc, this.connectedThread!);
      } catch (err) {
        this.fail(describeError(err));
        throw err;
      }
      this.ensure();
      const applied = new Promise<void>(resolve => {
        this.expected = { permission: msg.permission, confirmed: msg.confirmFull === true, inherited: inherited?.expected, done: resolve };
      });
      // If the requested values are *already* the confirmed native settings, some
      // versions acknowledge the RPC without emitting a redundant change event.
      const prior = this.native.effective;
      const unchanged = prior && (inherited ? samePolicy(prior, inherited.expected) :
        prior.profile && prior.profile === policy.permissions && prior.approval === policy.approvalPolicy && prior.reviewer === policy.approvalsReviewer) &&
        (!msg.model || this.info.model === msg.model) && this.info.effort === msg.effort;
      const result = rpc.request('thread/settings/update', {
        threadId: this.connectedThread, ...policy, model: msg.model, effort: msg.effort ?? null,
      });
      if (unchanged) {
        await result;
        this.ensure();
        requirePolicy(this.native.effective!, msg.permission, msg.confirmFull === true);
        this.native.permission = msg.permission;
        this.confirmedFull = msg.permission === 'full' && msg.confirmFull === true;
        this.expected?.done();
      }
      await Promise.all([result, Promise.race([applied, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new OfficeError('timeout')), 10000);
      })])]);
      this.ensure();
      const mismatch = msg.model && this.info.model !== msg.model ? 'model' : msg.effort && this.info.effort !== msg.effort ? 'effort' : undefined;
      if (mismatch) {
        this.fail(mismatch);
        throw new OfficeError(mismatch);
      }
      // Changing settings cannot repair a failed encrypted history.
      if (this.native.problem !== 'encrypted') this.native.problem = undefined;
    } catch (err) {
      if (describeError(err) === 'timeout') this.fail('timeout');
      throw err;
    } finally {
      clearTimeout(timer);
      this.expected = undefined;
      this.native.changing = false;
      this.update();
    }
  }

  private fail(code: string) {
    if (this.closed) return;
    if (this.live) {
      if (this.active || this.native.uncertain) this.native.interrupted = true;
      if (this.queue.length) this.native.paused = true;
      this.native.activityCode = undefined;
      this.reviews.clear();
      if (this.native.draft) this.info.sessionId = undefined;
      if (this.native.permission === 'full') this.native.permission = 'read-only';
      this.native.phase = 'unavailable';
      this.native.effective = this.info.activity = undefined;
      this.native.changing = false;
      this.native.problem = code;
      this.update('failed');
      this.worker.native = undefined;
    }
    this.close();
  }

  private detach(interrupt = false) {
    const rpc = this.rpc;
    const threadId = this.connectedThread;
    const release = this.release;
    this.release = this.rpc = this.connectedThread = undefined;
    if (!rpc || !threadId) { rpc?.close(); release?.(); return; }
    rpc.disconnected = rpc.event = undefined;
    const stop = async () => {
      if (interrupt && this.active) await rpc.request('turn/interrupt', { threadId, turnId: this.active }, 3000);
      await rpc.request('thread/unsubscribe', { threadId }, 3000);
    };
    void stop().catch(() => {}).finally(() => { rpc.close(); release?.(); });
  }

  close(interrupt = false) {
    this.closed = true;
    clearInterval(this.timer);
    this.reviews.clear();
    this.expected?.done();
    this.detach(interrupt);
  }
}
