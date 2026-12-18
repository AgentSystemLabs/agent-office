/**
 * The Office TV is the API-spending monitor: its screen shows each paid provider's balance, how much
 * has been used, and roughly what the balance can still produce. E opens the detail view
 * (ui/api-usage.ts). The figures come from GET /api/usage, which reads the providers server-side and
 * never sends a key to the browser.
 */
import type * as THREE from 'three';
import type { Ctx } from '../../core/context';
import { hintTitle, key, onE } from '../../core/hint';
import { openApiUsage } from '../../ui/api-usage';
import type { ApiUsageState } from '../../../shared/api-usage';
import { ApiUsageTexture } from './api-usage';

// The kinds of thing you can use that this defines (see InteractKinds in world/types.ts).
declare module '../../world/types' {
  interface InteractKinds {
    tv: true;
  }
}

const REFRESH_MS = 60_000;
const RETRY_MS = 10_000;

export function installTv(ctx: Ctx) {
  const texture = new ApiUsageTexture();
  const tvMat = ctx.office.tvScreen.material as THREE.MeshBasicMaterial;
  tvMat.color.set('#ffffff');
  tvMat.map = texture.texture;
  tvMat.toneMapped = false;
  tvMat.needsUpdate = true;

  let state: ApiUsageState | null = null;

  // Self-scheduling: back off to a minute once there's data, retry sooner while there isn't.
  async function refresh() {
    try {
      const r = await fetch('/api/usage', { credentials: 'same-origin', cache: 'no-store' });
      state = r.ok ? ((await r.json()) as ApiUsageState) : null;
    } catch {
      state = null;
    }
    texture.render(state);
    setTimeout(() => void refresh(), state ? REFRESH_MS : RETRY_MS);
  }

  function openDetail() {
    openApiUsage();
  }

  ctx.interactions.define('tv', {
    reach: 10,
    hint: () => ({ k: '', parts: [hintTitle('💰 API spending'), key('E', 'Details')] }),
    use: onE(() => openDetail()),
  });

  void refresh();

  return { openDetail, refresh };
}
