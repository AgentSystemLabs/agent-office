// The office's API-spending panel: GET /api/usage returns each provider's balance, usage and
// "what's left", aggregated server-side (see ../../api-usage.ts). Keys never reach the browser.
import { apiUsage } from '../../api-usage.js';
import { send } from '../util.js';
import type { Route } from '../router.js';

export const usageRoutes = {
  apiUsage: {
    method: 'GET',
    path: '/api/usage',
    auth: 'session',
    async handle(ctx, { res }) {
      try {
        return send(res, 200, await apiUsage(ctx.cfg));
      } catch {
        return send(res, 502, { error: 'API usage unavailable' });
      }
    },
  },
} satisfies Record<string, Route>;
