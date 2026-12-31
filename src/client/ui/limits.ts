import type { PlanWindow } from '../../shared/protocol';
import { store } from '../state';
import { $, h } from './dom';
import { panelHide } from './menu';

/** Numbers older than this say when they were read. */
const STALE_MS = 10 * 60_000;

/** "in 12m", "in 2h 5m", or "Tue 5:00 AM" once it is more than a day out. */
export function fmtReset(at: number, now = Date.now()): string {
  const mins = Math.ceil((at - now) / 60_000);
  if (mins <= 0) return 'now';
  if (mins < 60) return `in ${mins}m`;
  if (mins < 24 * 60) return `in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

const level = (pct: number) => (pct >= 90 ? 'over' : pct >= 75 ? 'near' : '');

function windowRow(w: PlanWindow, now: number): HTMLElement[] {
  const pct = Math.round(w.pct);
  const when = w.resetsAt ? new Date(w.resetsAt).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' }) : '';
  const scope = w.label === 'Week' ? ' (all models)' : '';
  const title = `${w.label}${scope}: ${pct}% used${when ? `\nStarts over ${when}` : ''}`;
  return [
    h(
      'div.row',
      { title },
      h('span.what', {}, w.label),
      h('b', { class: level(w.pct) }, `${pct}%`),
      w.resetsAt ? h('span.reset', {}, `resets ${fmtReset(w.resetsAt, now)}`) : null,
    ),
    h('div.meter', { class: level(w.pct), title, role: 'progressbar', 'aria-label': w.label, 'aria-valuenow': pct }, h('div.fill', { style: `width:${w.pct}%` })),
  ];
}

/** The Claude, Codex and Antigravity plans' 5-hour and weekly limits, under the workers. Click to read them again. */
export function renderLimits() {
  const plans = [
    { title: 'Claude limits', s: store.limits },
    { title: 'Codex limits', s: store.codexLimits },
    { title: 'Antigravity limits', s: store.agyLimits },
  ].filter((p) => p.s.windows.length);
  const el = $('limits');
  el.classList.toggle('hidden', !plans.length);
  if (!plans.length) return;
  const now = Date.now();
  el.replaceChildren(
    ...plans.flatMap(({ title, s }, i) => {
      const plan = s.plan ? s.plan.charAt(0).toUpperCase() + s.plan.slice(1) : '';
      return [
        h('h3', {}, title, plan ? h('span.plan', {}, plan) : null, i === 0 ? panelHide('limits') : null),
        ...s.windows.flatMap((w) => windowRow(w, now)),
        ...(now - s.at > STALE_MS ? [h('div.row.muted', {}, `As of ${new Date(s.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`)] : []),
      ];
    }),
  );
}
