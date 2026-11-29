import type http from 'node:http';
import type { ChatLine } from '../../../shared/protocol.js';
import { readBody, send } from '../../http/util.js';
import type { Ctx } from '../../office/context.js';

/** The marketing lead reports deliveries using its existing worker credentials. */
export async function marketingChat(ctx: Ctx, req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (req.method !== 'POST') return send(res, 405, {});
  const id = url.searchParams.get('worker') ?? '';
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const worker = ctx.workerFloor(id)?.workers.authenticate(id, token);
  if (!worker || worker.kind !== 'agent' || worker.deskId !== 'desk-10') return send(res, 403, {});
  let text: unknown;
  try {
    text = JSON.parse(await readBody(req)).text;
  } catch {
    return send(res, 400, {});
  }
  if (typeof text !== 'string' || !text.startsWith('MKT: ') || text.length > 500) return send(res, 400, {});
  const line: ChatLine = { from: worker.id, name: 'Phòng Marketing', color: '#2b2d42', text, at: Date.now() };
  ctx.chat.add(line);
  ctx.broadcast({ t: 'chat', ...line });
  return send(res, 200, { ok: true });
}
