import { isAgentEffort, isValidCodexModel, isCodexEnvironment } from '../../../shared/providers.js';
import { isPermission, type OfficeCommand } from '../../../shared/codex-office.js';
import { capabilities } from '../../native/catalogue.js';
import { readQuota } from '../../native/quota.js';
import { startFresh } from '../../native/recovery.js';
import { defaultFolder, history, safeDisplay, workingFolder } from '../../native/history.js';
import { describeError, nativeEnabled, OfficeError, withNative } from '../../native/rpc.js';
import { readBody, sameOrigin, send } from '../util.js';
import type { Route } from '../router.js';

/** Local admin only. History and original approval content never ride the floor broadcast.
 * This route does not accept raw native commands, arguments, options or arbitrary approvals. */
export const codexOfficeRoute: Route = {
  path: '/api/codex-office',
  auth: 'session',
  async handle(ctx, { session, req, res, url }) {
    if (!nativeEnabled() || ctx.cfg.host !== '127.0.0.1') return send(res, 404, { error: 'disabled' });
    if (!ctx.meOf(session.account?.id).admin || req.socket.remoteAddress !== '127.0.0.1') return send(res, 403, { error: 'admin' });
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if ((origin && !sameOrigin(req, ctx.cfg)) || (site && site !== 'same-origin' && site !== 'none')) return send(res, 403, { error: 'origin' });
    try {
      const query = url.searchParams;
      if (req.method === 'GET') {
        const action = query.get('action');
        if (action === 'reviews' || action === 'paused') {
          const id = query.get('worker') ?? '';
          const desk = ctx.workerFloor(id)?.workers.nativeDesk(id);
          if (!desk) return send(res, 404, { error: 'missing' });
          return send(res, 200, { items: action === 'reviews' ? desk.reviews.list() : desk.pausedItems() });
        }
        const provider = query.get('provider');
        if (!isCodexEnvironment(provider)) return send(res, 400, { error: 'profile' });
        if (action === 'quota' && provider === 'codex-plus') {
          return send(res, 200, await withNative(provider, readQuota));
        }
        if (action === 'history') {
          const cursor = query.get('cursor') || undefined;
          if (cursor && cursor.length > 2048) throw new OfficeError('protocol');
          return send(res, 200, await withNative(provider, client => history(client, provider, cursor)));
        }
        if (action === 'capabilities') {
          const floor = ctx.floors.get(query.get('floor') ?? '');
          return send(res, 200, { ...await capabilities(provider), defaultDir: defaultFolder(floor?.dir ?? ctx.cfg.dir) });
        }
      } else if (req.method === 'POST') {
        if (!sameOrigin(req, ctx.cfg) || req.headers['content-type']?.split(';')[0] !== 'application/json') return send(res, 403, { error: 'origin' });
        const data = JSON.parse(await readBody(req, 128 * 1024)) as OfficeCommand;
        if (!data || typeof data.worker !== 'string' || !/^[a-f0-9]{12}$/.test(data.worker)) throw new OfficeError('missing');
        const workers = ctx.workerFloor(data.worker)?.workers;
        const info = workers?.get(data.worker);
        if (!workers || !info?.native || !isCodexEnvironment(info.provider)) throw new OfficeError('missing');
        if (data.action === 'prompt') {
          if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 20000) throw new OfficeError('prompt');
          if (safeDisplay(data.text) !== data.text) throw new OfficeError('sensitive');
          if (!workers.nativeDesk(data.worker)) throw new OfficeError('connection');
          const error = workers.prompt(data.worker, data.text, session.account?.name);
          if (error) throw new OfficeError(error.startsWith('Could not save worker progress') ? 'storage' : 'busy');
        } else if (data.action === 'start-fresh') {
          await startFresh(workers, info, data);
        } else if (data.action === 'connect') {
          if (data.cwd !== undefined) {
            if (info.worktree || typeof data.cwd !== 'string' || !data.cwd.trim()) throw new OfficeError('cwd');
            data.cwd = workingFolder(ctx.cfg.dir, info.id, data.cwd);
          }
          if (data.model !== undefined && !isValidCodexModel(data.model)) throw new OfficeError('model');
          if (data.effort !== undefined && !isAgentEffort(data.effort)) throw new OfficeError('effort');
          if (data.permission !== undefined && (!isPermission(data.permission) || (data.permission === 'full' && data.confirmFull !== true))) throw new OfficeError('permission');
          if (workers.resume(data.worker, undefined, data)) throw new OfficeError('busy');
        } else {
          const desk = workers.nativeDesk(data.worker);
          if (!desk) throw new OfficeError('connection');
          await desk.command(data);
        }
        return send(res, 200, { ok: true });
      }
      return send(res, 400, { error: 'protocol' });
    } catch (error) {
      return send(res, 409, { error: describeError(error, 'protocol') });
    }
  },
};
