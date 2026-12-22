import { canReplaceDetached, isThreadId, type OfficeCommand } from '../../shared/codex-office.js';
import type { WorkerInfo } from '../../shared/protocol.js';
import type { WorkerManager } from '../workers.js';
import { OfficeError } from './rpc.js';

/** A separate, explicit recovery operation. Never use a missing rollout or invalid encrypted
 * content as permission to send a prompt to another thread, copy messages or change providers. */
export async function startFresh(workers: Pick<WorkerManager, 'get' | 'nativeDesk' | 'resume'>, info: WorkerInfo,
    request: Extract<OfficeCommand, { action: 'start-fresh' }>) {
  const n = info.native;
  if (!n || request.checked !== true || request.worker !== info.id || !isThreadId(request.previous) ||
      info.sessionId !== request.previous || n.draft || n.changing || n.pending || info.meeting) throw new OfficeError('session');
  const desk = workers.nativeDesk(info.id);
  if (desk) {
    if (n.phase !== 'connected' || n.problem !== 'encrypted' || info.status !== 'failed') throw new OfficeError('busy');
    await desk.command({ action: 'release', worker: info.id });
  } else if (!canReplaceDetached(n)) {
    throw new OfficeError('occupied');
  }
  if (workers.get(info.id) !== info || workers.nativeDesk(info.id) || info.sessionId !== request.previous) throw new OfficeError('busy');
  const priorUsage = info.usage;
  info.sessionId = info.usage = undefined;
  info.native = {
    permission: 'read-only', previousSession: request.previous, cwd: n.cwd,
    paused: !!n.queued, queued: n.queued, phase: 'connecting',
  };
  const error = workers.resume(info.id);
  if (error) {
    info.native = n;
    info.usage = priorUsage;
    info.sessionId = request.previous;
    throw new OfficeError('busy');
  }
}
