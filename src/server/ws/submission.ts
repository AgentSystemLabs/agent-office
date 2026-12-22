import type { Ctx } from '../office/context.js';
import type { Client } from '../office/client.js';
import type { ClientMsg } from '../../shared/protocol.js';
import { nativeEnabled } from '../native/rpc.js';

/** Recheck after asynchronous sign-in or fetching, before accepting work or starting a session. */
export function canSubmit(ctx: Ctx, c: Client) {
  return !nativeEnabled() || !!(c.admin && ctx.stillIn(c) && ctx.meOf(c.accountId).admin);
}

/** Only the originating socket gets this acknowledgement. It confirms local acceptance,
 * never that a provider has received the work or has completed a turn. */
export function acknowledge(ctx: Ctx, c: Client, msg: ClientMsg, saved: boolean) {
  if (!('requestId' in msg) || typeof msg.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(msg.requestId)) return;
  const requestId = msg.requestId;
  if (msg.t === 'queue.add') ctx.sendTo(c, { t: 'queue.receipt', requestId, saved });
  if (msg.t === 'worker.profile' || msg.t === 'worker.spawn' || msg.t === 'worker.prompt' || msg.t === 'station.prompt')
    ctx.sendTo(c, { t: 'worker.receipt', requestId, saved });
}
