// The models the hire dialog offers for the providers whose CLI lists them (see ../../models.ts).
import { nativeEnabled } from '../../native/rpc.js';
import { withEvidence } from '../../native/catalogue.js';
import { PROVIDER_META, isAgentProvider, isCodexEnvironment } from '../../../shared/providers.js';
import { send } from '../util.js';
import type { Route } from '../router.js';

export const agentRoutes = {
  /** GET /api/agents/<provider>/models */
  models: {
    method: 'GET',
    prefix: '/api/agents/',
    auth: 'session',
    async handle(ctx, { res, path, url, session }) {
      const [provider, what, ...rest] = path.slice('/api/agents/'.length).split('/');
      const catalogue = isAgentProvider(provider) && what === 'models' && !rest.length ? ctx.models[provider] : undefined;
      if (!catalogue || !isAgentProvider(provider)) return send(res, 404, { error: 'Not found' });
      try {
        const native = isCodexEnvironment(provider) && nativeEnabled();
        if (native && !ctx.meOf(session.account?.id).admin) return send(res, 403, { error: 'admin' });
        const models = await catalogue.get(native && url.searchParams.get('refresh') === '1');
        return send(res, 200, { models: native ? withEvidence(provider, models) : models });
      } catch {
        return send(res, 502, { error: `Could not load ${PROVIDER_META[provider].name} models` });
      }
    },
  },
} satisfies Record<string, Route>;
