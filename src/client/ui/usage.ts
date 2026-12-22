import { ui as localText } from './language';
import { isCodexEnvironment } from '../../shared/providers';
import { fmtCost, fmtTokens, tokensOf, type AgentProvider, type Usage } from '../../shared/protocol';
import { store } from '../state';
import { $, h } from './dom';
import { providerUsageState, providerUsageTracked, resolvedProvider } from './provider';

export { fmtCost, fmtTokens, tokensOf };

function displayedCost(u: Usage): string {
  return u.costKnown === false ? localText('cost unavailable') : fmtCost(u.cost);
}

/** e.g. "$0.42 · 38k tokens"; OpenCode's amount is explicitly an estimate. */
export function usageLabel(u: Usage, provider: AgentProvider = 'claude'): string {
  const money = (provider === 'codex' || isCodexEnvironment(provider)) && u.costKnown !== true
    ? localText('cost unavailable')
    : u.costKnown === false
      ? localText('cost unavailable')
      : `${fmtCost(u.cost)}${provider === 'opencode' ? localText(' reported') : ''}`;
  // DeepSeek Harness reports what is in the context window, not a token split.
  if (provider === 'dsh') {
    const window = u.contextSize !== undefined ? ` / ${fmtTokens(u.contextSize)}` : '';
    const spend = u.costKnown === true ? `${fmtCost(u.cost)} · ` : '';
    return localText`${u.incomplete ? 'Partial: ' : ''}${spend}${fmtTokens(tokensOf(u))}${window} context`;
  }
  return localText`${u.incomplete ? "Partial: " : ""}${money} · ${fmtTokens(tokensOf(u))} tokens`;
}

/** The breakdown behind a figure, for a tooltip. */
export function usageTitle(u: Usage, provider: AgentProvider = 'claude'): string {
  const money = (provider === 'codex' || isCodexEnvironment(provider)) && u.costKnown !== true ? localText('cost unavailable') : u.costKnown === false ? localText('cost unavailable') : fmtCost(u.cost);
  const calls = (provider === 'codex' || isCodexEnvironment(provider)) || u.callsKnown === false
    ? localText('API call count unavailable')
    : provider === 'opencode'
      ? localText`${u.calls} reported call${u.calls === 1 ? '' : 's'}`
      : localText`${u.calls} API call${u.calls === 1 ? '' : 's'}`;
  const dshContext = u.contextSize !== undefined ? localText`${fmtTokens(tokensOf(u))} of ${fmtTokens(u.contextSize)} context tokens` : localText`${fmtTokens(tokensOf(u))} context tokens`;
  return [
    ...(u.incomplete ? [localText('Partial metrics: some session history is still loading or unavailable.')] : []),
    (provider === 'codex' || isCodexEnvironment(provider))
      ? localText`Codex root-session metrics; subagent usage is not included; ${money}; ${calls}`
      : provider === 'opencode'
        ? localText`OpenCode reported estimate ${money}; model/provider estimate, not billing; ${calls}`
        : provider === 'dsh'
          ? localText`DeepSeek Harness context usage from ACP: ${dshContext}; session cost ${u.costKnown === true ? money : localText('unavailable')}; ${calls}`
          : localText`${money} over ${calls}`,
    localText`input ${fmtTokens(u.input)} · output ${fmtTokens(u.output)}`,
    localText`reasoning ${fmtTokens(u.reasoning ?? 0)}`,
    localText`cache write ${fmtTokens(u.cacheWrite)} · cache read ${fmtTokens(u.cacheRead)}`,
  ].join('\n');
}

export function overBudget(): boolean {
  const s = store.usage;
  return s.budget !== undefined && s.today.cost >= s.budget;
}

/** New hires are refused: the daily budget is spent and the office runs with --budget-pause. */
export const hiringPaused = () => store.usage.pauseHiring && overBudget();

/** The sidebar's spend lines: what the workers at their desks cost, today's total and the budget. */
export function renderUsage() {
  const s = store.usage;
  let now = 0;
  let currentOpenCodeCost = 0;
  let currentOpenCodeTokens = 0;
  let currentOpenCodeInput = 0;
  let currentOpenCodeOutput = 0;
  let currentOpenCodeReasoning = 0;
  let currentOpenCodeCacheWrite = 0;
  let currentOpenCodeCacheRead = 0;
  let currentOpenCodeReports = 0;
  let currentOpenCodeCostUnknown = false;
  let currentOpenCodeIncomplete = false;
  let openCodeWaiting = false;
  let currentCodexCost = 0;
  let currentCodexTokens = 0;
  let currentCodexInput = 0;
  let currentCodexOutput = 0;
  let currentCodexReasoning = 0;
  let currentCodexCacheWrite = 0;
  let currentCodexCacheRead = 0;
  let currentCodexReports = 0;
  let currentCodexCostUnknown = false;
  let currentCodexIncomplete = false;
  let codexWaiting = false;
  let currentDshTokens = 0;
  let currentDshContext = 0;
  let currentDshReports = 0;
  let currentDshCost = 0;
  let currentDshCostKnown = false;
  let dshWaiting = false;
  let untracked = false;
  for (const w of store.workers.values()) {
    if (w.kind !== 'agent') continue;
    const provider = resolvedProvider(w.provider, store.project);
    const state = providerUsageState(provider, store.project, w.usage);
    if (state === 'untracked') untracked = true;
    if (provider === 'opencode') {
      if (!w.usage) {
        openCodeWaiting = true;
        continue;
      }
      currentOpenCodeReports++;
      if (w.usage.incomplete) currentOpenCodeIncomplete = true;
      currentOpenCodeTokens += tokensOf(w.usage);
      currentOpenCodeInput += w.usage.input;
      currentOpenCodeOutput += w.usage.output;
      currentOpenCodeReasoning += w.usage.reasoning ?? 0;
      currentOpenCodeCacheWrite += w.usage.cacheWrite;
      currentOpenCodeCacheRead += w.usage.cacheRead;
      if (w.usage.costKnown === false) currentOpenCodeCostUnknown = true;
      else currentOpenCodeCost += w.usage.cost;
    }
    if (provider === 'codex' || isCodexEnvironment(provider)) {
      if (!w.usage) {
        if (['starting', 'working', 'needs_input'].includes(w.status)) codexWaiting = true;
        continue;
      }
      currentCodexReports++;
      if (w.usage.incomplete) currentCodexIncomplete = true;
      currentCodexTokens += tokensOf(w.usage);
      currentCodexInput += w.usage.input;
      currentCodexOutput += w.usage.output;
      currentCodexReasoning += w.usage.reasoning ?? 0;
      currentCodexCacheWrite += w.usage.cacheWrite;
      currentCodexCacheRead += w.usage.cacheRead;
      if (w.usage.costKnown !== true) currentCodexCostUnknown = true;
      else currentCodexCost += w.usage.cost;
    }
    if (provider === 'dsh') {
      if (!w.usage) {
        dshWaiting = true;
        continue;
      }
      currentDshReports++;
      currentDshTokens += tokensOf(w.usage);
      if (w.usage.contextSize !== undefined) currentDshContext = Math.max(currentDshContext, w.usage.contextSize);
      if (w.usage.costKnown === true) {
        currentDshCost += w.usage.cost;
        currentDshCostKnown = true;
      }
    }
    if (providerUsageTracked(provider, store.project, w.usage) && w.usage?.costKnown !== false && !w.usage?.incomplete) now += w.usage?.cost ?? 0;
  }
  const head = $('workers-cost');
  head.textContent = now > 0 ? fmtCost(now) : '';
  head.title = localText('Current desks: tracked Claude Code costs plus reported OpenCode and DeepSeek Harness estimates; Codex root-session tokens appear below; sessions with unavailable cost or partial history are excluded.');

  const el = $('usage');
  const any = s.total.calls > 0 || s.budget !== undefined || untracked || currentOpenCodeReports > 0 || openCodeWaiting || currentCodexReports > 0 || codexWaiting || currentDshReports > 0 || dshWaiting;
  el.classList.toggle('hidden', !any);
  if (!any) return;
  const over = overBudget();
  el.classList.toggle('over', over);
  const rows: HTMLElement[] = [];
  if (s.total.calls > 0 || s.budget !== undefined) {
    rows.push(
      h(
        'div.row',
        {},
        h('span', {}, localText('💸 Claude Code today')),
        h('b', { title: usageTitle(s.today, 'claude') }, displayedCost(s.today)),
        s.budget !== undefined ? h('span.muted', {}, localText`of ${fmtCost(s.budget)}`) : h('span.muted', {}, localText`· ${fmtTokens(tokensOf(s.today))} tokens`),
      ),
    );
  }
  if (s.budget !== undefined) {
    const pct = Math.min(100, (s.today.cost / s.budget) * 100);
    const state = over ? (s.pauseHiring ? localText('Budget spent — no new hires until tomorrow') : localText('Budget spent')) : localText`${Math.round(pct)}% of today's budget`;
    rows.push(h('div.budget', { class: over ? 'over' : pct >= 80 ? 'near' : '', title: state, role: 'progressbar', 'aria-valuenow': Math.round(pct) }, h('div.fill', { style: `width:${pct}%` })));
  }
  if (s.total.calls > 0 || s.budget !== undefined) rows.push(h('div.row.muted', { title: usageTitle(s.total, 'claude') }, localText`Claude Code all time ${displayedCost(s.total)} · ${fmtTokens(tokensOf(s.total))} tokens`));
  if (currentOpenCodeReports > 0) {
    const amount = currentOpenCodeCostUnknown ? localText('cost unavailable') : localText`${fmtCost(currentOpenCodeCost)} reported`;
    rows.push(
      h(
        'div.row.muted',
        {
          title: [
            localText('OpenCode current-desk metrics are model/provider estimates, not billing.'),
            localText`input ${fmtTokens(currentOpenCodeInput)} · output ${fmtTokens(currentOpenCodeOutput)}`,
            localText`reasoning ${fmtTokens(currentOpenCodeReasoning)}`,
            localText`cache write ${fmtTokens(currentOpenCodeCacheWrite)} · cache read ${fmtTokens(currentOpenCodeCacheRead)}`,
          ].join('\n'),
        },
        localText`OpenCode ${currentOpenCodeIncomplete ? localText("partial") : localText("current desks")} ${amount} · ${fmtTokens(currentOpenCodeTokens)} tokens`,
      ),
    );
  }
  if (openCodeWaiting) rows.push(h('div.row.muted', { title: localText('OpenCode usage appears after its first metrics report.') }, localText('OpenCode metrics waiting for first report')));
  if (currentCodexReports > 0) {
    const amount = currentCodexCostUnknown ? localText('cost unavailable') : fmtCost(currentCodexCost);
    rows.push(
      h(
        'div.row.muted',
        {
          title: [
            localText('Codex current-desk metrics cover the root session only; subagent usage is not included; cost is unavailable.'),
            localText`input ${fmtTokens(currentCodexInput)} · output ${fmtTokens(currentCodexOutput)}`,
            localText`reasoning ${fmtTokens(currentCodexReasoning)}`,
            localText`cache write ${fmtTokens(currentCodexCacheWrite)} · cache read ${fmtTokens(currentCodexCacheRead)}`,
          ].join('\n'),
        },
        localText`Codex ${currentCodexIncomplete ? localText('partial') : localText('current desks')} ${amount} · ${fmtTokens(currentCodexTokens)} tokens`,
      ),
    );
  }
  if (codexWaiting) rows.push(h('div.row.muted', { title: localText('Codex usage appears after its first root-session metrics report; subagent usage is not included.') }, localText('Codex usage unavailable')));
  if (currentDshReports > 0) {
    const context = currentDshContext > 0 ? ` / ${fmtTokens(currentDshContext)}` : '';
    const spend = currentDshCostKnown ? `${fmtCost(currentDshCost)} · ` : '';
    rows.push(
      h(
        'div.row.muted',
        {
          title: [
            localText('DeepSeek Harness reports what is in each session\u2019s context window over ACP after a turn; cost appears only when the harness supplies it, and is never billing.'),
            localText`${currentDshReports} worker${currentDshReports === 1 ? '' : 's'} · ${fmtTokens(currentDshTokens)}${context} context tokens`,
          ].join('\n'),
        },
        localText`DeepSeek Harness current desks ${spend}${fmtTokens(currentDshTokens)}${context} context`,
      ),
    );
  }
  if (dshWaiting) rows.push(h('div.row.muted', { title: localText('DeepSeek Harness usage appears after its first ACP usage update.') }, localText('DeepSeek Harness metrics waiting for first report')));
  if (untracked) {
    rows.push(h('div.row.muted', { title: localText('Custom provider usage is not reported by the office.') }, localText('Custom usage untracked · budget and totals cover Claude Code only')));
  }
  el.replaceChildren(...rows);
}
