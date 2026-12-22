import type { AgentEffort, CodexEnvironment } from '../../shared/providers.js';
import { isValidCodexModel } from '../../shared/providers.js';
import type { NativeInfo } from '../../shared/codex-office.js';
import type { WorkerStatus } from '../../shared/protocol.js';
import type { Worker, WorkerContext } from '../workers/types.js';
import type { HeadlessTerminal } from '../workers/terminal.js';
import { codexTokenUsage } from '../codex-usage.js';
import { toolAction } from '../../shared/actions.js';
import { recordCompletion } from './catalogue.js';
import { safeDisplay } from './history.js';
import { Reviews } from './reviews.js';
import { describeError, OfficeError, type Json, type RpcId } from './rpc.js';

export function turnStatus(s: string): NativeInfo['lastOutcome'] {
  switch (s) {
    case 'completed': return 'done';
    case 'failed': return 'failed';
    case 'interrupted': return 'cancelled';
  }
}

/** Render plain output only. Never interpret provider text as terminal control sequences. */
export function printable(text: string) {
  return safeDisplay(text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\n/g, '\r\n');
}

export class NativeEvents {
  readonly reviews = new Reviews();
  protected active?: string;
  protected sending = false;
  protected ended = new Set<string>();
  protected delivered = new Set<string>();
  protected readonly native: NativeInfo;
  protected readonly info: Worker['info'];
  protected readonly queue: string[];
  protected turnModel?: { model?: string; effort?: AgentEffort };
  private error?: string;
  private firstReview?: string;

  constructor(protected ctx: WorkerContext, protected worker: Worker, private term: HeadlessTerminal, protected provider: CodexEnvironment) {
    this.info = worker.info;
    this.native = worker.info.native!;
    this.queue = worker.nativeQueue ??= [];
  }

  protected get live(): boolean {
    return !this.ctx.closing && this.ctx.workers.get(this.info.id) === this.worker && Object.is(this.worker.native, this);
  }

  protected output(value: string) {
    if (!this.live) return;
    const text = printable(value);
    this.term.write(text);
    this.worker.screenDirty = this.worker.unsaved = true;
    if (this.worker.viewers.size) this.ctx.events.data(this.info.id, text, [...this.worker.viewers.keys()]);
  }

  protected update(status?: WorkerStatus) {
    if (!this.live) return;
    this.native.pending = this.reviews.size;
    this.native.queued = this.queue.length;
    if (status && status !== this.info.status) this.ctx.setStatus(this.worker, status);
    else this.ctx.emit(this.worker);
    return this.ctx.persist() !== false;
  }

  protected remember(id: string) {
    if (this.ended.size >= 100) this.ended.delete(this.ended.values().next().value!);
    this.ended.add(id);
  }

  protected started(id: string) {
    if (!id || this.ended.has(id) || this.active === id) return;
    if (!this.sending || this.active) throw new OfficeError('occupied');
    this.active = this.native.lastTurn = id;
    this.native.uncertain = false;
    this.native.lastOutcome = undefined;
    this.turnModel = { model: this.info.model, effort: this.info.effort };
    this.error = this.native.problem = undefined;
    this.delivered.clear();
    this.reviews.clear();
    this.update('working');
  }

  protected finish(turn: Json) {
    const status = turnStatus(turn?.status);
    if (!status || !turn?.id || this.active !== turn.id || this.ended.has(turn.id)) return;
    this.remember(turn.id);
    this.reviews.clear();
    this.active = undefined;
    this.native.interrupted = false;
    this.native.lastOutcome = status;
    this.native.paused = status !== 'done' && this.queue.length > 0;
    this.native.activityCode = undefined;
    this.info.activity = this.info.action = undefined;
    this.native.problem = status === 'failed' ? describeError(turn.error, this.error ?? 'turn') : undefined;
    if (status === 'done' && this.turnModel && this.delivered.size) {
      recordCompletion(this.provider, this.turnModel.model, this.turnModel.effort);
      this.native.confirmed = this.info.model === this.turnModel.model && this.info.effort === this.turnModel.effort;
    }
    this.output('\n');
    this.update(status);
  }

  protected pendingChanged() {
    if (!this.active) return;
    const first = this.reviews.list()[0];
    if (first?.key !== this.firstReview) {
      this.native.reviewRevision = (this.native.reviewRevision ?? 0) + 1;
      this.firstReview = first?.key;
    }
    this.info.activity = this.native.activityCode = first ? (first.kind === 'input' ? 'Waiting for your answer' : 'Waiting for approval') : undefined;
    this.update(first ? 'needs_input' : 'working');
  }

  /** Only a live request for this exact turn can raise the red mark. Unrelated native tool
   * events and delayed approvals cannot reopen it, even when hooks have not been trusted. */
  protected onTurn(method: string, params: Json, id?: RpcId) {
    if (method === 'turn/started') return this.started(params.turn?.id);
    if (method === 'turn/completed') return this.finish(params.turn);
    if (method === 'thread/tokenUsage/updated') {
      if (params.turnId && params.turnId !== this.native.lastTurn) return;
      const u = params.tokenUsage?.total;
      const usage = u && codexTokenUsage({ input_tokens: u.inputTokens, output_tokens: u.outputTokens, total_tokens: u.totalTokens,
        reasoning_output_tokens: u.reasoningOutputTokens, cached_input_tokens: u.cachedInputTokens, cache_write_input_tokens: u.cacheWriteInputTokens });
      if (usage) { this.info.usage = { ...usage, model: this.info.model }; this.update(); }
      return;
    }
    if (!this.active || (params.turnId && params.turnId !== this.active)) return;
    if (id !== undefined) {
      if (!params.turnId || !this.reviews.add(method, id, params)) throw new OfficeError('review');
      return this.pendingChanged();
    }
    if (method === 'serverRequest/resolved') {
      if (this.reviews.resolved(params.requestId)) this.pendingChanged();
      return;
    }
    if (method === 'error' && !params.willRetry) this.error = describeError(params.error, 'turn');
    const item = params.item;
    if (method === 'item/started' && item?.type === 'fileChange') this.reviews.preview(item);
    if (method === 'item/started' && item && !this.reviews.size) {
      const label: Record<string, string> = {
        commandExecution: 'Running a command', fileChange: 'Editing files', webSearch: 'Searching the web',
        mcpToolCall: 'Using a tool', reasoning: 'Reasoning', agentMessage: 'Writing a reply', plan: 'Planning',
      };
      if (Object.hasOwn(label, item.type)) {
        this.info.activity = this.native.activityCode = label[item.type];
        this.info.action = toolAction(item.type === 'fileChange' ? 'Edit' : item.type === 'webSearch' ? 'WebSearch' : item.type);
        this.update();
      }
    }
    if (method === 'item/completed' && item?.type === 'agentMessage' && typeof item.id === 'string' && !!item.id &&
        typeof item.text === 'string' && !!item.text.trim() && !this.delivered.has(item.id)) {
      this.delivered.add(item.id);
      this.output('\n' + item.text + '\n');
    }
    if (method === 'model/rerouted' && isValidCodexModel(params.toModel)) {
      this.info.model = params.toModel;
      this.info.effort = undefined;
      this.native.confirmed = false;
      this.turnModel = undefined;
      if (this.info.usage) this.info.usage.model = params.toModel;
      this.update();
    }
  }
}
