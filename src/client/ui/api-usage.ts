import './api-usage.css';
import { fmtUsd, type ApiProviderCard, type ApiUsageState } from '../../shared/api-usage';
import { h, openModal, timeAgo } from './dom';

/** One provider's detail block: full usage, per-unit cost, and the note on where the figures come from. */
function providerRow(card: ApiProviderCard): HTMLElement {
  const status = card.status;
  const left = card.balanceUsd !== null ? `$${fmtUsd(card.balanceUsd)}` : 'unavailable';
  const used = card.usedUsd !== null ? `$${fmtUsd(card.usedUsd)}` : '—';
  const units = card.units
    .map((u) => h('li', {}, h('b', {}, u.label), h('span.muted', {}, `$${u.perUnitUsd.toFixed(u.perUnitUsd < 0.01 ? 4 : 3)} each`)))
    ;
  return h(
    'div.api-row',
    {},
    h(
      'div.api-row-head',
      {},
      h('span.api-name', {}, `${card.emoji} ${card.name}`),
      h('span.pill', { class: status }, status === 'ok' ? 'live' : status),
    ),
    h(
      'div.api-figures',
      {},
      h('div.api-figure', {}, h('span.api-num', {}, left), h('span.api-label', {}, 'left')),
      h('div.api-figure', {}, h('span.api-num.muted', {}, used), h('span.api-label', {}, 'used')),
    ),
    card.whatsLeft.length
      ? h('div.api-whatsleft', {}, h('span.muted', {}, 'Still buys roughly '), h('b', {}, card.whatsLeft.join(' · ')))
      : h('div.api-whatsleft', {}, h('span.muted', {}, 'No balance figure to estimate from.')),
    h('ul.api-units', {}, ...units),
    h('p.api-note', {}, status === 'ok' ? `Live${card.fetchedAt ? ` · ${timeAgo(card.fetchedAt)}` : ''} — ${card.note}` : card.note),
  );
}

/**
 * The detail view behind the TV's API-spending cards: every provider's full usage, the per-unit costs
 * and the note on where each figure comes from. Opened with E at the TV (see features/tv).
 */
export function openApiUsage() {
  const body = h('div.body.api-usage');
  const close = h('button.btn.close', { 'aria-label': 'Close' }, '✕');
  const el = h(
    'div.modal.api-usage',
    { role: 'dialog', 'aria-label': 'API spending', style: 'width:min(760px,100%)' },
    h('header', {}, h('h2', {}, '💰 API spending'), close),
    body,
    h('footer', {}, h('span.grow', {}, 'Balances are cached for a few minutes. API keys stay on the server.')),
  );

  let state: ApiUsageState | null = null;

  async function load() {
    try {
      const r = await fetch('/api/usage', { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      state = (await r.json()) as ApiUsageState;
    } catch {
      state = null;
    }
    render();
  }

  function render() {
    if (!state) {
      body.replaceChildren(h('p.empty', {}, 'Could not load API spending.'));
      return;
    }
    body.replaceChildren(
      h('p.note', { style: 'margin:0 0 12px' }, `What the office's paid providers have left, and roughly what that still buys. Updated ${timeAgo(state.at)}.`),
      ...state.providers.map(providerRow),
    );
  }

  const modal = openModal(el, { doing: '💰 at the API monitor', onClose: () => clearInterval(tick) });
  const tick = setInterval(() => void load(), 60_000);
  close.addEventListener('click', () => modal.close());
  void load();
}
