import { ui as localText } from './language';
import './provider.css';
import type { AgentChoice, AgentEffort, AgentProvider, ProjectInfo, Usage, WorkerInfo } from '../../shared/protocol';
import { AGENT_EFFORTS, isAgentEffort } from '../../shared/protocol';
import { AGENT_PROVIDERS, CLAUDE_MODEL_NAMES, CODEX_EFFORTS, PROVIDER_META, claudeModelName, isAgentProvider, isClaudeModel, isCodexEnvironment, takesEffort, type ModelOption } from '../../shared/providers';
import { store } from '../state';
import { h } from './dom';
import { t, zh } from './language';
import { bi } from './native/api';
import { nativeOptions, preferred } from './native/options';
import type { CodexChoice } from '../../shared/codex-office';

export const PROVIDER_LABEL = Object.fromEntries(AGENT_PROVIDERS.map((p) => [p, !zh() && p === 'codex-plus' ? 'Official Codex Plus' : !zh() && p === 'codex-fly' ? 'Codex Feiyu API' : PROVIDER_META[p].label])) as Record<AgentProvider, string>;

export const EFFORT_LABEL: Record<AgentEffort, string> = {
  none: t('No reasoning'),
  minimal: t('Minimal'),
  low: t('Low'),
  medium: t('Medium'),
  high: t('High'),
  xhigh: t('Extra high'),
  max: t('Max'),
  ultra: t('Ultra'),
  persistent: t('Persistent'),
};

/** Claude Code's models go by their names, and so does a custom --agent's, which is read the same way. */
const namesClaude = (provider: AgentProvider | undefined) => provider === 'claude' || provider === 'custom';

/** What a model is called: "Opus 5.5" for Claude Code's `opus` or `claude-opus-5-5`, and the id itself for the others. */
export function modelName(provider: AgentProvider | undefined, model: string): string {
  if (!namesClaude(provider)) return model;
  return isClaudeModel(model) ? CLAUDE_MODEL_NAMES[model] : (claudeModelName(model) ?? model);
}

/**
 * A short badge for the task card / sidebar: "Opus 5.5", "Opus 5.5 · High", "gpt-5.5 · High".
 * `runs` is the model its session says it's on (Usage.model): for Claude Code that's surer than
 * what an alias stands for, and it's there for a worker left on the default too.
 */
export function modelBadge(provider: AgentProvider | undefined, model: string | undefined, effort: AgentEffort | undefined, runs?: string): string | undefined {
  const id = namesClaude(provider) || isCodexEnvironment(provider) ? (runs ?? model) : (model ?? runs);
  const parts = [id ? modelName(provider, id) : undefined, effort && takesEffort(provider) ? EFFORT_LABEL[effort] : undefined].filter((v): v is string => !!v);
  return parts.length ? parts.join(' · ') : undefined;
}

/** What a worker runs, in a line: "Claude Code · Opus 5.5 · High", or only "Codex" for one on its defaults that hasn't said. */
export function engineLabel(w: Pick<WorkerInfo, 'provider' | 'model' | 'effort' | 'usage'>, project: ProjectInfo | null): string {
  const badge = modelBadge(w.provider, w.model, w.effort, w.usage?.model);
  return badge ? `${providerLabel(w.provider, project)} · ${badge}` : providerLabel(w.provider, project);
}

/** Providers the server says this project can start. */
export function supportedProviders(project: ProjectInfo | null): AgentProvider[] {
  const values = project?.agentProviders?.filter(isAgentProvider) ?? [];
  if (project?.nativeCodex) values.sort((a, b) => Number(isCodexEnvironment(b)) - Number(isCodexEnvironment(a)));
  if (values.length) return [...new Set(values)];
  return project?.defaultProvider && PROVIDER_LABEL[project.defaultProvider] ? [project.defaultProvider] : ['claude'];
}

/** Resolve old workers/tasks that have no provider metadata to the configured default. */
export function resolvedProvider(provider: AgentProvider | undefined, project: ProjectInfo | null): AgentProvider {
  // A worker/task keeps its identity even if the office was later restarted with a
  // configuration that no longer offers that provider.
  if (provider && PROVIDER_LABEL[provider]) return provider;
  const configured = project?.defaultProvider;
  return configured && PROVIDER_LABEL[configured] ? configured : supportedProviders(project)[0];
}

export function providerLabel(provider: AgentProvider | undefined, project: ProjectInfo | null): string {
  return PROVIDER_LABEL[resolvedProvider(provider, project)];
}

export function providerUsageTracked(provider: AgentProvider | undefined, project: ProjectInfo | null, usage?: Usage): boolean {
  return !!PROVIDER_META[resolvedProvider(provider, project)].usage.tracked || usage !== undefined;
}

export type ProviderUsageState = 'tracked' | 'waiting' | 'untracked';

/** Distinguishes a provider with no first report from one whose metrics are intentionally unavailable. */
export function providerUsageState(provider: AgentProvider | undefined, project: ProjectInfo | null, usage?: Usage): ProviderUsageState {
  const { tracked, reports } = PROVIDER_META[resolvedProvider(provider, project)].usage;
  if (usage) return 'tracked';
  return tracked || reports ? 'waiting' : 'untracked';
}

/**
 * The short "no numbers yet" suffix for a tracked-but-silent provider, shared by the terminal, the
 * workers list and the queue so all three say the same thing.
 */
export function providerWaitingLabel(provider: AgentProvider | undefined, project: ProjectInfo | null): string {
  if (isCodexEnvironment(provider) || provider === 'codex') return bi('尚無用量資料', 'No usage data');
  return t(PROVIDER_META[resolvedProvider(provider, project)].usage.waiting ?? '');
}

export function providerUsageNote(provider: AgentProvider): string {
  if (isCodexEnvironment(provider) && store.project?.nativeCodex) return bi('原生 Codex 追蹤工作與用量，無須信任辦公室 Hooks。', 'Native Codex tracks turns and tokens without Office hooks.');
  return t(PROVIDER_META[provider].usage.note);
}

/**
 * The worker a new one starts on unless someone picks another: the one set in ⚙️ Settings, or the
 * office's --agent on its own default model.
 */
export function officeChoice(project: ProjectInfo | null): AgentChoice {
  const picked = store.prompts.agent;
  if (picked && supportedProviders(project).includes(picked.provider)) {
    return { provider: picked.provider, ...(picked.model ? { model: picked.model } : {}), ...(picked.effort ? { effort: picked.effort } : {}) };
  }
  return { provider: resolvedProvider(project?.defaultProvider, project) };
}

/** Quick hires (cards, stations and queue) use that profile's safe preference. Never grant full access. */
export function quickChoice(provider = officeChoice(store.project).provider) {
  if (!store.project?.nativeCodex || !isCodexEnvironment(provider)) return;
  const permission = preferred(provider);
  if (permission !== 'full') return { permission };
}

/** "Claude Code · Opus · High", "Claude Code", "OpenCode · anthropic/claude-sonnet-4", "Grok · grok-4.6". */
export function choiceLabel(choice: AgentChoice): string {
  const badge = modelBadge(choice.provider, choice.model, choice.effort);
  return badge ? `${PROVIDER_LABEL[choice.provider]} · ${badge}` : PROVIDER_LABEL[choice.provider];
}

export interface ProviderPicker {
  element: HTMLElement;
  value(): AgentProvider;
  /** The model picked for it, when one was: an id its provider takes (a Claude Code alias, an OpenCode provider/model, a Codex model). */
  model(): string | undefined;
  /** The reasoning effort picked for it, when one was (Pi calls it thinking). */
  effort(): AgentEffort | undefined;
  /** Reports a visible field error for a typed model its provider doesn't take. */
  valid(): boolean;
  codex?(): CodexChoice | undefined;
  permission?(): Exclude<CodexChoice['permission'], 'full'> | undefined;
}

export interface AgentFields extends ProviderPicker {
  /** Puts the fields on this provider, model and effort. */
  set(choice: AgentChoice): void;
  load(): void;
  /** What they're on now. */
  choice(): AgentChoice;
}

/** Each provider's models as its CLI listed them, kept a minute; one that couldn't be listed isn't asked again for as long. */
const catalogues = new Map<AgentProvider, { list?: ModelOption[]; failed?: boolean; at: number; request?: Promise<void> }>();
const CATALOGUE_TTL_MS = 60_000;

/** Asks for a provider's models, unless what's here is fresh: then there's nothing to wait for. */
function loadCatalogue(provider: AgentProvider, refresh = false): Promise<void> | undefined {
  const c = catalogues.get(provider) ?? { at: 0 };
  catalogues.set(provider, c);
  if (!refresh && (c.list || c.failed) && Date.now() - c.at < CATALOGUE_TTL_MS) return undefined;
  c.request ??= fetch(`/api/agents/${provider}/models${refresh ? '?refresh=1' : ''}`, { credentials: 'same-origin', cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { models?: unknown };
      const valid = PROVIDER_META[provider].validModel;
      const seen = new Set<string>();
      c.list = (Array.isArray(body.models) ? (body.models as Partial<ModelOption>[]) : [])
        .filter((m): m is ModelOption => !!m && !!valid?.(m.id) && !seen.has(m.id) && !!seen.add(m.id))
        .map((m) => ({ id: m.id, source: m.source, completed: Array.isArray(m.completed) ? m.completed.filter(isAgentEffort) : undefined, isDefault: m.isDefault === true, name: typeof m.name === 'string' ? m.name : undefined, efforts: Array.isArray(m.efforts) ? m.efforts.filter(isAgentEffort) : undefined }));
      c.failed = false;
    })
    .catch(() => {
      c.list = undefined;
      c.failed = true;
    })
    .finally(() => {
      c.at = Date.now();
      c.request = undefined;
    });
  return c.request;
}

/**
 * The provider, model and effort fields: a provider selector that never offers a provider outside
 * the server's metadata, with its model and reasoning effort underneath. Which of those a provider
 * takes, and how its model is asked for, is its row in the provider table (shared/providers.ts), so
 * a provider added there gets its fields here.
 */
export function agentFields(project: ProjectInfo | null, id: string, initial: AgentChoice, label = localText('Provider')): AgentFields {
  const options = supportedProviders(project);
  const fallback = resolvedProvider(project?.defaultProvider, project);
  const select = h('select.provider-select', { id, 'aria-label': localText('Worker provider') }) as HTMLSelectElement;
  for (const provider of options) select.append(h('option', { value: provider }, PROVIDER_LABEL[provider]));
  const note = h('small.provider-note');
  // A model is picked from a list or typed in, by provider: the two controls take turns.
  const modelLabel = h('label', {}, localText('Model')) as HTMLLabelElement;
  const modelSelect = h('select', { id: `${id}-model` }) as HTMLSelectElement;
  const modelInput = h('input', { type: 'text', id: `${id}-model-id`, list: `${id}-models`, autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const suggestions = h('datalist', { id: `${id}-models` });
  const effortLabel = h('label', { for: `${id}-effort` }, localText('Effort'));
  const effortSelect = h('select', { id: `${id}-effort` }) as HTMLSelectElement;
  effortSelect.append(h('option', { value: '' }, localText('Default')));
  for (const e of CODEX_EFFORTS) effortSelect.append(h('option', { value: e }, EFFORT_LABEL[e]));
  const hint = h('small.provider-model-hint');
  const refresh = h('button.btn.small', { type: 'button' }, bi('重新整理模型', 'Refresh models'));
  const manual = h('button.btn.small', { type: 'button' });
  const controls = h('div.provider-refresh', {}, refresh, manual);
  let manualMode = false;
  const fields = h('div.provider-model', {}, modelLabel, modelSelect, modelInput, suggestions, effortLabel, effortSelect, controls, hint);
  const element = h('div.provider-choice', {}, h('label', { for: id }, t(label)), select, note, fields);

  const value = () => (options.includes(select.value as AgentProvider) ? (select.value as AgentProvider) : fallback);
  const meta = () => PROVIDER_META[value()];
  /** Its models: the ones it always has, or the ones its CLI listed. */
  const known = (): readonly ModelOption[] => {
    const list = meta().models?.fixed ?? catalogues.get(value())?.list ?? [];
    if (list.length || !isCodexEnvironment(value())) return list;
    // A default is a useful suggestion for its own provider, never evidence of supported efforts.
    const saved = officeChoice(project);
    return saved.provider === value() && saved.model && meta().validModel?.(saved.model) ? [{ id: saved.model }] : [];
  };
  /** Typed in: for a provider whose model is, and for one whose list couldn't be had. */
  const typed = () => isCodexEnvironment(value()) && project?.nativeCodex ? manualMode || !!catalogues.get(value())?.failed :
    meta().models?.pick === 'typed' || !!(meta().models?.catalog && catalogues.get(value())?.failed);
  /** The model id the fields are on, whichever control is showing. */
  let chosen = '';
  /**
   * Puts both controls on `id`: the list gets it as an option of its own when it isn't one of the
   * provider's (a saved one, or the list is still on its way). What's being typed is left alone.
   */
  const pick = (id: string) => {
    const models = known();
    chosen = id;
    modelSelect.replaceChildren(h('option', { value: '' }, t(meta().models?.unset ?? 'Default')), ...models.map((m) => h('option', { value: m.id }, isCodexEnvironment(value()) ? m.id + (m.isDefault ? bi('（預設）', ' (default)') : '') + (m.completed ? ' ✓' : '') : m.name ?? m.id)));
    if (id && !models.some((m) => m.id === id)) modelSelect.append(h('option', { value: id }, id));
    modelSelect.value = id;
    if (modelInput.value.trim() !== id) modelInput.value = id;
    suggestions.replaceChildren(...models.map((m) => h('option', { value: m.id, label: m.name })));
  };
  /** The efforts on offer: the ones the model picked takes, where its catalogue says. */
  const paintEffort = () => {
    const entry = known().find((o) => o.id === chosen);
    const record = catalogues.get(value());
    const pending = !record || !!record.request;
    const reported = project?.nativeCodex && isCodexEnvironment(value()) && entry && !['observed', 'native'].includes(entry.source ?? '') ? pending ? undefined : [] : entry?.efforts;
    // In the absence of a catalogue, preserve an explicit saved choice but never guess supported levels.
    const efforts = reported ?? (isCodexEnvironment(value())
      ? (!project?.nativeCodex || pending ? (isAgentEffort(effortSelect.value) ? [effortSelect.value] : []) : [])
      : undefined);
    for (const option of effortSelect.options) {
      const level = option.value as AgentEffort;
      // Only offer the Codex-specific levels when discovered or already saved for this model.
      const extra = !AGENT_EFFORTS.includes(level) && value() === 'codex' && option.selected;
      option.hidden = option.disabled = !!level && !(efforts?.includes(level) ?? (AGENT_EFFORTS.includes(level) || extra));
    }
    if (effortSelect.selectedOptions[0]?.disabled) effortSelect.value = '';
    effortSelect.disabled = efforts?.length === 0;
    effortSelect.title = efforts?.length === 0 ? bi('此模型沒有回報可選的推理強度', 'This model has no reported reasoning levels') : '';
  };
  /** Shows the fields the provider takes. */
  const paint = () => {
    const m = meta();
    const field = m.models;
    const catalogue = catalogues.get(value());
    const dual = isCodexEnvironment(value()) && !!project?.nativeCodex;
    controls.classList.toggle('hidden', !dual);
    element.classList.toggle('native-choice', dual);
    manual.textContent = typed() ? bi('改用模型清單', 'Pick from list') : bi('手動輸入模型 ID', 'Type model ID');
    manual.disabled = !!catalogue?.failed;
    refresh.disabled = !!catalogue?.request;
    note.textContent = providerUsageNote(value());
    modelLabel.classList.toggle('hidden', !field);
    modelSelect.classList.toggle('hidden', !field || typed());
    modelInput.classList.toggle('hidden', !field || !typed());
    modelLabel.htmlFor = typed() ? modelInput.id : modelSelect.id;
    for (const control of [modelSelect, modelInput]) control.setAttribute('aria-label', localText`${PROVIDER_LABEL[value()]} model`);
    modelInput.placeholder = t(field?.unset ?? '');
    modelInput.maxLength = field?.max ?? 256;
    effortLabel.textContent = t(m.effortLabel ?? 'Effort');
    effortLabel.classList.toggle('hidden', !m.takesEffort);
    effortSelect.classList.toggle('hidden', !m.takesEffort);
    effortSelect.setAttribute('aria-label', m.effortLabel ? localText`${PROVIDER_LABEL[value()]} ${t(m.effortLabel).toLowerCase()} level` : localText`${PROVIDER_LABEL[value()]} reasoning effort`);
    if (!field) hint.textContent = t(m.unpicked ?? '');
    else if (field.catalog && catalogue?.request) hint.textContent = bi('正在取得模型清單…', 'Loading models…');
    else if (field.catalog && catalogue?.failed) hint.textContent = bi('無法列出模型。可保留預設或手動輸入模型 ID。', 'Models unavailable. Keep the default or enter an ID.');
    else if (isCodexEnvironment(value()) && catalogue?.list) {
      const entry = catalogue.list.find(o => o.id === chosen);
      const source = entry?.source ?? catalogue.list[0]?.source;
      const from = chosen && !entry ? bi('手動輸入', 'Manual entry') : source === 'native' ? bi('原生 Codex 目錄', 'Native Codex catalogue') :
        source === 'configured' ? bi('本機設定', 'Local configuration') : source === 'cache' ? bi('本機快取', 'Local cache') :
        source === 'observed' ? bi('實際回覆紀錄', 'Observed replies') : source === 'cli' ? bi('CLI 建議', 'CLI suggestions') : bi('無可用清單', 'No catalogue');
      const levels = entry?.completed?.map(e => EFFORT_LABEL[e]).join('、');
      hint.textContent = from + ' · ' + (entry?.completed ? bi('本次辦公室啟動後，此模型曾成功回覆', 'A reply succeeded in this office run') + (levels ? '（' + levels + '）' : '') :
        chosen && !entry ? bi('手填 ID 尚未驗證，由供應商決定可用性。', 'Manual ID unverified. Availability depends on the provider.') :
          bi('清單與推理強度僅供選擇，未經實際回覆驗證。', 'Listed models and levels are suggestions, not API verification.'));
    } else hint.textContent = t(field.hint);
    fields.classList.toggle('hidden', !field && !m.takesEffort && !hint.textContent);
    paintEffort();
  };
  /** Asks the provider's CLI for its models, only once someone can see the fields. */
  const load = (force = false) => {
    const provider = value();
    if (!meta().models?.catalog || !element.isConnected || element.closest('.hidden')) return;
    const loading = loadCatalogue(provider, force);
    if (!loading) return;
    paint();
    void loading.then(() => {
      if (value() !== provider) return;
      pick(chosen);
      paint();
    });
  };
  const set = (c: AgentChoice) => {
    select.value = options.includes(c.provider) ? c.provider : options.includes(fallback) ? fallback : options[0];
    manualMode = false;
    const mine = select.value === c.provider;
    pick(mine && c.model && meta().validModel?.(c.model) ? c.model : '');
    modelInput.setCustomValidity('');
    effortSelect.value = mine && c.effort && meta().takesEffort ? c.effort : '';
    paint();
    load();
  };
  set(initial);
  // Another provider's model and effort mean nothing to this one: it starts on its own defaults.
  select.addEventListener('change', () => set({ provider: value() }));
  modelSelect.addEventListener('change', () => {
    if (isCodexEnvironment(value()) && chosen !== modelSelect.value) effortSelect.value = '';
    pick(modelSelect.value);
    paint();
  });
  modelInput.addEventListener('input', () => {
    if (isCodexEnvironment(value()) && chosen !== modelInput.value.trim()) effortSelect.value = '';
    chosen = modelInput.value.trim();
    modelInput.setCustomValidity('');
    paint();
  });
  // Fields put on their provider before anyone could see them (in ⚙️ Settings) ask once they're on the page, or once they're used.
  setTimeout(load, 0);
  fields.addEventListener('focusin', () => load());
  refresh.onclick = () => load(true);
  manual.onclick = () => {
    manualMode = !manualMode;
    pick(chosen);
    paint();
    (typed() ? modelInput : modelSelect).focus();
  };
  const model = () => (chosen && meta().validModel?.(chosen) ? chosen : undefined);
  const effort = () => (meta().takesEffort && isAgentEffort(effortSelect.value) && !effortSelect.selectedOptions[0]?.disabled ? effortSelect.value : undefined);
  return {
    element,
    value,
    effort,
    model,
    set, load,
    choice: () => ({ provider: value(), ...(model() ? { model: model() } : {}), ...(effort() ? { effort: effort() } : {}) }),
    valid: () => {
      const okay = !chosen || !!meta().validModel?.(chosen);
      modelInput.setCustomValidity(okay ? '' : t(meta().models?.invalid ?? 'That isn’t a model id this provider takes.'));
      if (!okay) modelInput.reportValidity();
      return okay;
    },
  };
}

/**
 * Which worker to start: the office's default (⚙️ Settings), shown as a line, with an ✏️ Edit button
 * that opens the provider, model and effort fields to pick another for this one.
 */
export function providerPicker(project: ProjectInfo | null, id: string, label = localText('Worker'), options?: { kind: 'hire' | 'queue'; worktree?: HTMLInputElement }): ProviderPicker {
  let editing = false;
  const fields = agentFields(project, id, officeChoice(project));
  if (project?.nativeCodex && options) {
    const extra = nativeOptions(id, { ...options, picked: row => {
      fields.set(row ? { provider: fields.value(), model: row.model, effort: row.model ? row.effort : undefined } : { provider: fields.value() });
    } });
    const element = h('div.provider-pick', {}, fields.element, extra.element);
    fields.element.addEventListener('input', extra.resetConsent);
    fields.element.querySelector('.provider-select')?.addEventListener('change', () => void extra.load(fields.value()));
    void extra.load(fields.value());
    return { ...fields, element, codex: extra.value, permission: extra.safePermission, valid: () => {
      if (!fields.valid() || !extra.valid()) return false;
      extra.savePreference();
      return true;
    } };
  }
  fields.element.classList.add('hidden');
  const current = h('span.provider-current');
  const edit = h('button.btn.small', { type: 'button', 'aria-expanded': 'false' }) as HTMLButtonElement;
  const element = h('div.provider-pick', {}, h('div.provider-summary', {}, h('span.provider-label', {}, label), current, edit), fields.element);
  const paint = () => {
    const def = officeChoice(project);
    current.textContent = choiceLabel(def);
    current.title = store.prompts.agent ? localText('The office’s default worker, set in ⚙️ Settings') : localText('The office’s default worker (its --agent); an admin can pick another in ⚙️ Settings');
    current.classList.toggle('hidden', editing);
    edit.textContent = editing ? localText('↺ Use the default') : localText('✏️ Edit');
    edit.title = editing ? localText`Back to ${choiceLabel(def)}` : localText('Pick another provider, model or effort for this one');
    edit.setAttribute('aria-expanded', String(editing));
    fields.element.classList.toggle('hidden', !editing);
  };
  edit.addEventListener('click', () => {
    editing = !editing;
    paint();
    // They open on the default as it is now.
    if (!editing) return;
    fields.set(officeChoice(project));
    (fields.element.querySelector('select') as HTMLSelectElement | null)?.focus();
  });
  paint();
  // The default can change while this is open; it goes once its window has closed.
  const off = store.on('prompts', () => (element.isConnected ? paint() : off()));
  return {
    element,
    value: () => (editing ? fields.value() : officeChoice(project).provider),
    model: () => (editing ? fields.model() : officeChoice(project).model),
    effort: () => (editing ? fields.effort() : officeChoice(project).effort),
    valid: () => !editing || fields.valid(),
  };
}
