import * as THREE from 'three';
import { fmtUsd, type ApiProviderCard, type ApiUsageState } from '../../../shared/api-usage';

const FONT = 'Nunito, ui-rounded, system-ui, sans-serif';
const INK = '#1b1d2e';
const PANEL = '#25283d';
const MUTED = '#9aa0b8';
const TEXT = '#f8f9fa';

/** The monitor's dark accent colors, shared with the detail view. */
export const USAGE_COLORS = {
  good: '#06d6a0',
  warn: '#ffd166',
  bad: '#ef476f',
  info: '#5bc0eb',
  accent: '#ff8a5b',
} as const;

function statusColor(card: ApiProviderCard): string {
  return card.status === 'ok' ? USAGE_COLORS.good : card.status === 'manual' ? USAGE_COLORS.warn : card.status === 'unavailable' ? USAGE_COLORS.bad : MUTED;
}

/** Providers with a real figure first, then the manual ones; the unavailable/unkeyed last. */
function order(card: ApiProviderCard): number {
  return card.status === 'ok' ? 0 : card.status === 'manual' ? 1 : 2;
}

/**
 * The Office TV's screen: the API-spending dashboard. Draws the top providers as cards — name, $ left,
 * how much is used, and a "what's left" line — onto the TV's texture. The detail view (ui/api-usage.ts)
 * opens with E.
 */
export class ApiUsageTexture {
  readonly texture: THREE.CanvasTexture;
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private drawn = '';

  constructor() {
    // The TV's own shape (TV is 6.4 × 3.6 m in shared/layout.ts).
    this.canvas.width = 1280;
    this.canvas.height = 720;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
  }

  /** Redraw only when what's shown changed. */
  render(state: ApiUsageState | null) {
    const key = JSON.stringify(state?.providers ?? null);
    if (key === this.drawn) return;
    this.drawn = key;
    const g = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    g.fillStyle = INK;
    g.fillRect(0, 0, W, H);

    // Header: what this is, and how fresh it is.
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillStyle = TEXT;
    g.font = `900 44px ${FONT}`;
    g.fillText('💰 API spending', 34, 66);
    const ago = state ? `updated ${timeAgo(state.at)}` : 'loading…';
    g.textAlign = 'right';
    g.fillStyle = MUTED;
    g.font = `700 26px ${FONT}`;
    g.fillText(ago, W - 34, 66);
    g.textAlign = 'left';

    if (!state) {
      this.empty(g, W, H, 'Loading API balances…');
      return;
    }
    const shown = [...state.providers].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)).slice(0, 5);
    if (!shown.length) {
      this.empty(g, W, H, 'No API providers configured');
      return;
    }
    this.cards(g, shown, W, H);
    this.texture.needsUpdate = true;
  }

  private empty(g: CanvasRenderingContext2D, W: number, H: number, text: string) {
    g.textAlign = 'center';
    g.fillStyle = MUTED;
    g.font = `800 34px ${FONT}`;
    g.fillText(text, W / 2, H / 2);
    g.textAlign = 'left';
    this.texture.needsUpdate = true;
  }

  /** The cards: one column per provider, five across. */
  private cards(g: CanvasRenderingContext2D, cards: ApiProviderCard[], W: number, H: number) {
    const pad = 24;
    const gap = 16;
    const top = 104;
    const bottom = 24;
    const cw = (W - pad * 2 - gap * (cards.length - 1)) / cards.length;
    const ch = H - top - bottom;
    cards.forEach((card, i) => {
      const x = pad + i * (cw + gap);
      this.card(g, card, x, top, cw, ch);
    });
  }

  private card(g: CanvasRenderingContext2D, card: ApiProviderCard, x: number, y: number, w: number, h: number) {
    const color = statusColor(card);
    g.fillStyle = PANEL;
    roundRect(g, x, y, w, h, 18);
    g.fill();

    const pad = 18;
    // Provider name and emoji.
    g.textAlign = 'left';
    g.fillStyle = TEXT;
    g.font = `800 ${Math.round(w / 9.5)}px ${FONT}`;
    g.fillText(`${card.emoji} ${card.name}`, x + pad, y + 46);
    g.fillStyle = MUTED;
    g.font = `700 22px ${FONT}`;
    g.textAlign = 'right';
    g.fillText(card.status === 'ok' ? 'live' : card.status, x + w - pad, y + 46);
    g.textAlign = 'left';

    // The dollar amount left, or why there's no figure.
    const hasBalance = card.balanceUsd !== null;
    if (hasBalance) {
      g.fillStyle = color;
      g.font = `900 ${Math.round(w / 6.4)}px ${FONT}`;
      g.fillText(`$${fmtUsd(card.balanceUsd!)}`, x + pad, y + 118);
      g.fillStyle = MUTED;
      g.font = `700 22px ${FONT}`;
      g.fillText('left', x + pad, y + 148);
    } else {
      g.fillStyle = color;
      g.font = `800 34px ${FONT}`;
      g.fillText('unavailable', x + pad, y + 112);
    }

    // Used, and a bar against what's left + used.
    const used = card.usedUsd ?? 0;
    const total = hasBalance ? card.balanceUsd! + used : 0;
    const pct = total > 0 ? Math.max(0, Math.min(1, used / total)) : 0;
    g.fillStyle = MUTED;
    g.font = `700 22px ${FONT}`;
    g.fillText(used > 0 || card.usedUsd !== null ? `$${fmtUsd(used)} used` : '', x + pad, y + 186);
    // The bar.
    const bx = x + pad;
    const by = y + 200;
    const bw = w - pad * 2;
    const bh = 12;
    g.fillStyle = '#3a3d55';
    roundRect(g, bx, by, bw, bh, 6);
    g.fill();
    if (pct > 0) {
      g.fillStyle = pct >= 0.85 ? USAGE_COLORS.bad : pct >= 0.6 ? USAGE_COLORS.warn : USAGE_COLORS.good;
      roundRect(g, bx, by, Math.max(bh, bw * pct), bh, 6);
      g.fill();
    }

    // What's left.
    const whats = card.whatsLeft;
    g.fillStyle = TEXT;
    g.font = `800 26px ${FONT}`;
    g.fillText(whats[0] ?? '', x + pad, y + 258);
    if (whats[1]) {
      g.fillStyle = MUTED;
      g.font = `700 22px ${FONT}`;
      g.fillText(whats[1], x + pad, y + 288);
    }
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

/** "just now", "2m ago", … for the header's freshness note. */
function timeAgo(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}
