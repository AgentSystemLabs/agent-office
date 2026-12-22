import type { WorkerInfo } from '../../shared/protocol.js';
import { jobOf } from '../../shared/worker-profile.js';
import { safeDisplay } from '../native/history.js';
import { findWorker } from '../office-workers.js';
import type { WorkerManager } from './manager.js';

type Directory = Pick<WorkerManager, 'list' | 'prompt' | 'resume'>;

/** The native directory is a projection of live records. Do not publish conversations,
 * projects, native session IDs, credentials, pending reviews or terminal contents. */
export function directoryEntry(w: WorkerInfo) {
  return { id: w.id, name: w.name, ...jobOf(w), status: w.status };
}

export type Delivery = { error: string; status: number } | { target: WorkerInfo; notice: string };

/** Resolve at delivery, then address the worker by ID. Both transports supply their own
 * authenticated sender. No model text is interpreted as a command or an approval. */
export function tellWorker(workers: Directory, from: WorkerInfo, args: unknown): Delivery {
  const fail = (error: string, status = 400) => ({ error, status });
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(k => !['worker', 'prompt', 'purpose'].includes(k))) return fail('Invalid message');
  const { worker, prompt, purpose = 'message' } = args as Record<string, unknown>;
  if (typeof worker !== 'string' || !worker.trim() || worker.length > 128) return fail('Use a worker name or ID');
  if (purpose !== 'message' && purpose !== 'task') return fail('Choose message or task');
  if (typeof prompt !== 'string' || !prompt.trim()) return fail('Say what to tell it: prompt');
  if (prompt.length > 20000 || safeDisplay(prompt) !== prompt || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(prompt)) {
    return fail('This prompt cannot be sent');
  }
  const target = findWorker(workers.list(), worker);
  if (typeof target === 'string') return fail(target, 404);
  if (target.id === from.id) return fail("That's you");
  if (target.kind !== 'agent') return fail(target.name + ' is a shell, not an agent');
  if (target.status === 'needs_input') return fail('Open the terminal to review the current request');
  // A native worker can only hand work to a connected AI desk, never a raw terminal.
  if (from.native && !target.native) return fail('Choose a connected native AI worker');
  const sender = JSON.stringify({ name: from.name, id: from.id });
  const task = purpose === 'task';
  const prefix = process.env.AGENT_OFFICE_LANGUAGE === 'en'
    ? '[Office ' + (task ? 'task' : 'message') + ' from AI colleague ' + sender + ' · no additional permissions]'
    : '[辦公室' + (task ? '工作指派' : '訊息') + ' · AI 同事 ' + sender + ' · 未授予額外權限]';
  const text = prefix + '\n' + prompt.trim().replace(/\r\n?/g, '\n');
  if (text.length > 20000) return fail('The prompt including sender details exceeds 20,000 characters');
  let error = workers.prompt(target.id, text, from.name, from.id);
  if (error === 'Worker is not running' && !target.native) error = workers.resume(target.id, text);
  if (error) return fail(error);
  return { target, notice: from.name + (task ? ' assigned a task to ' : ' sent a message to ') + target.name };
}
