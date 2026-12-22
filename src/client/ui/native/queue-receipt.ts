import type { QueueClientMsg, WorkerClientMsg } from '../../../shared/protocol';
import type { Net } from '../../net';

type Channel = Pick<Net, 'up' | 'send' | 'onMessage' | 'onStatus'>;
type QueueSubmission = Extract<QueueClientMsg, {t:'queue.add'}>;
export type WorkerSubmission = Extract<WorkerClientMsg, {t:'worker.spawn'|'worker.profile'|'worker.prompt'|'station.prompt'}>;

export const submitToQueue = (net: Channel, message: QueueSubmission) => requestReceipt(net, message);

/** Keep the exact input unless this socket receives a confirmation for this submission. */
export function requestReceipt(net: Channel, message: QueueSubmission | WorkerSubmission): Promise<boolean | undefined> {
  if (!net.up) return Promise.resolve(undefined);
  const requestId = crypto.randomUUID();
  return new Promise(resolve => {
    const finish = (result?: boolean) => {
      clearTimeout(timer);
      offMessage();
      offStatus();
      resolve(result);
    };
    const receipt = message.t === 'queue.add' ? 'queue.receipt' : 'worker.receipt';
    const offMessage = net.onMessage(msg => {
      if (msg.t === receipt && msg.requestId === requestId) finish(msg.saved);
    });
    const offStatus = net.onStatus(up => { if (!up) finish(); });
    const timer = setTimeout(() => finish(), 15000);
    try { net.send({ ...message, requestId }); }
    catch { finish(); }
  });
}
