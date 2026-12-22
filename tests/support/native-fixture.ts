/** In-process, deterministic native protocol fixture. No daemon, login, hooks, network or model call. */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { WorkerInfo, WorkerStatus } from '../../src/shared/protocol.js';
import type { Worker, WorkerContext } from '../../src/server/workers/types.js';
import { newWorker } from '../../src/server/workers/worker.js';
import { newTracker } from '../../src/server/usage.js';
import type { HeadlessTerminal } from '../../src/server/workers/terminal.js';
import { NativeDesk } from '../../src/server/native/desk.js';
import { OfficeError, type Rpc, type Json, type RpcId } from '../../src/server/native/rpc.js';

export const model = 'office-test-alpha';
export const other = 'office-test-beta';
export function list() {
  return [
    { id: model, model, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, 'high'] },
    { id: other, model: other, supportedReasoningEfforts: ['medium', 'ultra'] },
  ];
}
export function policy(profile = ':read-only', reviewer = 'user') {
  return {
    approvalsReviewer: reviewer, approvalPolicy: 'on-request', activePermissionProfile: { id: profile },
    sandbox: { type: profile === ':read-only' ? 'readOnly' : profile === ':workspace' ? 'workspaceWrite' : 'dangerFullAccess', networkAccess: profile === ':danger-full-access' },
  };
}

export class FixtureRpc implements Rpc {
  id = randomUUID();
  turn = randomUUID();
  last?: Json;
  cwd = '';
  model = model;
  level: string | null = 'low';
  provider = 'openai';
  loaded: string[] = [];
  requests: { method: string; params: Json }[] = [];
  answers: { id: RpcId; result?: Json }[] = [];
  closed = false;
  event?: Rpc['event'];
  disconnected?: Rpc['disconnected'];
  intercept?: (method: string, params: Json) => Json | undefined | Promise<Json | undefined>;
  settings(profile?: string, reviewer?: string) {
    return { cwd: this.cwd, modelProvider: this.provider, model: this.model, reasoningEffort: this.level, ...policy(profile, reviewer) };
  }
  thread() {
    return { id: this.id, modelProvider: this.provider, cwd: this.cwd, status: { type: 'notLoaded' }, source: 'cli' };
  }
  async request(method: string, params: Json): Promise<Json> {
    this.requests.push({ method, params });
    const override = await this.intercept?.(method, params);
    if (override) return override;
    switch (method) {
      case 'model/list': return { data: list() };
      case 'permissionProfile/list': return { data: [':read-only', ':workspace', ':danger-full-access'].map(id => ({ id, allowed: true })) };
      case 'thread/list': return { data: [this.thread()] };
      case 'thread/read': return { thread: { ...this.thread(), status: {type:'idle'}, canAcceptDirectInput:true, model:this.model, reasoningEffort:this.level } };
      case 'thread/loaded/list': return { data: this.loaded };
      case 'thread/start':
      case 'thread/resume': {
        if (params.ephemeral) return { ...this.settings(), cwd: params.cwd, thread: { ...this.thread(), id: randomUUID(), ephemeral: true } };
        this.cwd = params.cwd;
        this.model = params.model ?? this.model;
        this.level = params.config?.model_reasoning_effort ?? this.level;
        return { ...this.settings(params.permissions, params.approvalsReviewer), thread: this.thread() };
      }
      case 'thread/settings/update':
        this.model = params.model || this.model;
        this.level = params.effort ?? null;
        this.send('thread/settings/updated', {threadSettings: this.settings(params.permissions, params.approvalsReviewer)});
        return {};
      case 'hooks/list': return { data: [{ hooks: [{ enabled: true, trustStatus: 'untrusted' }, {enabled: false}] }] };
      case 'turn/start':
        this.turn = randomUUID();
        return { turn: { id: this.turn, status: 'inProgress' } };
      case 'turn/interrupt': this.finish('interrupted'); return {};
      case 'thread/turns/list': return { data: this.last ? [this.last] : [] };
      case 'thread/unsubscribe': return { status: 'unsubscribed' };
      default: throw new OfficeError('protocol');
    }
  }
  send(method: string, params: Json = {}, id?: RpcId) {
    this.event?.(method, { threadId: this.id, turnId: this.turn, ...params }, id);
  }
  message(text: string, id = 'msg-1') { this.send('item/completed', { item: {id, type: 'agentMessage', text} }); }
  finish(status = 'completed', message?: string) {
    this.last = {id: this.turn, status, ...(message ? {error: {message}} : {})};
    this.send('turn/completed', { turn: this.last });
  }
  answer(id: RpcId, result?: Json) { this.answers.push({ id, result }); }
  close() { this.closed = true; }
  calls(method: string) { return this.requests.filter(x=>x.method === method).map(x=>x.params); }
}

export const tick = () => new Promise<void>(resolve=>setImmediate(resolve));
export function nativeFixture(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'office-desk-'));
  const rpc = new FixtureRpc();
  rpc.cwd = dir;
  const info: WorkerInfo = {
    id: '0123456789ab', kind: 'agent', provider: 'codex-plus', deskId: 'desk-1',
    name: 'Save', color: '#4a84cd', status: 'starting', acked: true, createdAt: 1, createdBy: 'Tester',
    cols: 100, rows: 30, viewers: [], viewerIds: [], native: { permission: 'inherit' },
  };
  const worker = newWorker(info, newTracker());
  const events: WorkerStatus[] = [];
  const output: string[] = [];
  const prompts: string[] = [];
  const ctx = {
    workers: new Map([[info.id, worker]]), closing: false,
    setStatus: (w: Worker, status: WorkerStatus) => { w.info.status = status; events.push(status); },
    emit: () => {}, persist: () => {},
    notePrompt: (_w: Worker, prompt: string) => prompts.push(prompt),
  } as unknown as WorkerContext;
  const term = { write: (s: string) => output.push(s) } as unknown as HeadlessTerminal;
  const desk = worker.native = new NativeDesk(ctx, worker, term, 'codex-plus', dir, async () => rpc);
  t.after(async () => {
    desk.close();
    await tick();
    rmSync(dir, {recursive:true, force:true, maxRetries:5, retryDelay:100});
  });
  return {ctx, desk, dir, worker, info, native: info.native!, rpc, events, output, prompts};
}
