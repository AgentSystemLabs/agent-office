import { randomUUID } from 'node:crypto';
import type { OfficeCommand, ReviewRequest } from '../../shared/codex-office.js';
import { safeDisplay } from './history.js';
import { OfficeError, type Json, type Rpc, type RpcId } from './rpc.js';

type Reply = Extract<OfficeCommand, { action: 'review' }>;
interface Pending {
  id: RpcId;
  request: ReviewRequest;
  params: Json;
  method: string;
}

const kinds = new Map<string, ReviewRequest['kind']>([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'file'],
  ['item/permissions/requestApproval', 'permissions'],
  ['item/tool/requestUserInput', 'input'],
  ['mcpServer/elicitation/request', 'other'],
]);

/** Approvals never enter worker broadcasts, terminal scrollback, tasks, logs or workers.json.
 * The authenticated administrator fetches them separately. Terminal keystrokes cannot approve. */
export class Reviews {
  private rows = new Map<string, Pending>();
  private previews = new Map<string, string>();
  /** An approval without a readable preview must never become a blind file grant. */
  preview(item: Json) {
    if (item.type !== 'fileChange' || !item.id) return;
    this.previews.delete(item.id);
    if (this.previews.size >= 16 || !Array.isArray(item.changes) || !item.changes.length ||
        !item.changes.every((c: Json) => typeof c?.path === 'string' && typeof c.diff === 'string' && c.diff.length > 0)) return;
    const raw = JSON.stringify(item.changes, null, 2);
    if (raw.length <= 50000 && raw === safeDisplay(raw) && !/[\p{Cf}]/u.test(raw)) this.previews.set(item.id, raw);
  }
  get size() { return this.rows.size; }
  list() { return [...this.rows.values()].map(x => x.request); }
  clear() { this.rows.clear(); this.previews.clear(); }
  resolved(id: RpcId) {
    for (const [key, row] of this.rows) if (row.id === id) return this.rows.delete(key);
    return false;
  }

  add(method: string, id: RpcId, params: Json): boolean {
    const kind = kinds.get(method);
    if (!kind) return false;
    if ([...this.rows.values()].some(row => row.id === id)) return true;
    if (this.rows.size >= 32) throw new OfficeError('review');
    const raw = JSON.stringify({ method, params }, null, 2);
    const redacted = safeDisplay(raw);
    const key = randomUUID();
    const hidden = raw.length > 50_000 || raw !== redacted || /[\p{Cf}]/u.test(raw) ||
      params.questions?.some?.((q: Json) => q?.isSecret) || kind === 'other' && params.mode === 'openai/userVerification';
    const canAccept = !params.availableDecisions || (Array.isArray(params.availableDecisions) && params.availableDecisions.includes('accept'));
    const cancelOnly = (kind === 'command' || kind === 'file') && Array.isArray(params.availableDecisions) &&
      !params.availableDecisions.includes('decline') && params.availableDecisions.includes('cancel');
    const changes = !hidden && kind === 'file' ? this.previews.get(params.itemId) : undefined;
    const permissions = params.permissions;
    const scoped = permissions && typeof permissions === 'object' && !Array.isArray(permissions) &&
      Object.keys(permissions).every(k => k === 'network' || k === 'fileSystem') && (permissions.fileSystem || permissions.network);
    const request: ReviewRequest = {
      ...(changes && { changes }), ...(cancelOnly && { declineEndsTurn: true }),
      key, kind, original: hidden ? '' : raw,
      allow: !hidden && canAccept && (kind === 'command' ? !!params.command || !!params.networkApprovalContext :
        kind === 'file' ? !!changes && !params.grantRoot : kind === 'permissions' ? !!scoped : false),
    };
    if (kind === 'input' && !hidden && Array.isArray(params.questions) && params.questions.length > 0 &&
        params.questions.every(q => typeof q?.id === 'string' && typeof q.question === 'string')) {
      request.questions = params.questions.map(q => ({
        id: q.id, header: String(q.header ?? ''), question: q.question, other: q.isOther === true,
        options: Array.isArray(q.options) ? q.options.map((o: Json) => ({ label: String(o.label), description: String(o.description ?? '') })) : [],
      }));
    }
    this.rows.set(key, { request, id, params, method });
    return true;
  }

  reply(rpc: Rpc, msg: Reply) {
    const row = this.rows.get(msg.key);
    if (!row || !['accept', 'decline', 'answer'].includes(msg.decision)) throw new OfficeError('expired');
    const { request: r, params } = row;
    const accept = msg.decision === 'accept';
    if ((accept && !r.allow) || (msg.decision === 'answer' && r.kind !== 'input')) throw new OfficeError('review');
    let response: Json;
    if (r.kind === 'input') {
      if (!r.questions || msg.decision !== 'answer') throw new OfficeError('review');
      const answers: Json = Object.create(null);
      for (const q of r.questions) {
        const value = msg.answers?.[q.id];
        if (typeof value !== 'string' || !value.trim() || value.length > 8000 || safeDisplay(value) !== value) throw new OfficeError('review');
        if (!q.other && q.options.length && !q.options.some(o => o.label === value)) throw new OfficeError('review');
        answers[q.id] = { answers: [value] };
      }
      response = { answers };
    } else if (r.kind === 'permissions') {
      response = { permissions: accept ? params.permissions : {}, scope: 'turn' };
    } else if (r.kind === 'other') {
      response = { action: 'decline', content: null, _meta: null };
    } else {
      let decision = msg.decision;
      if (params.availableDecisions && !params.availableDecisions.includes(decision)) {
        if (accept || !params.availableDecisions.includes('cancel')) throw new OfficeError('review');
        response = { decision: 'cancel' };
      } else response = { decision };
    }
    rpc.answer(row.id, response);
    this.rows.delete(msg.key);
  }
}
