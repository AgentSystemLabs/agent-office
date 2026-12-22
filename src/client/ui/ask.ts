import { workerLabel, type WorkerProfile } from '../../shared/worker-profile';
import { profileFields } from './worker-profile';
import { finishSubmission, promptCheck, type Submission } from './native/prompt-check';
import { ui as localText } from './language';
import type { CodexChoice } from '../../shared/codex-office';
import './ask.css';
import type { AgentEffort, AgentProvider, WorkerStatus } from '../../shared/protocol';
import { h, openModal, STATUS_LABEL } from './dom';
import { store } from '../state';
import { providerPicker, type ProviderPicker } from './provider';
import { repoPicker } from './prompt';
import { dictateField } from './dictate';

// Send a prompt about an issue or PR to a worker: a new one at a free desk, or one already sitting
// at a desk (it lands in their input box, queued if they're busy).

export interface AskWorker {
  id: string;
  name: string;
  color: string;
  status: WorkerStatus;
}

export interface AskOptions {
  title: string;
  /** Told to the worker before your text, so it knows what you mean. Shown, not editable. */
  context?: string;
  /** A ready-made prompt to start from. */
  initial?: string;
  placeholder?: string;
  /** The desk a new worker would take, when one is free. */
  newDesk?: string;
  workers: AskWorker[];
  /** Offer the "own git worktree" option for a new worker. */
  worktreeOption: boolean;
  /** Offer the configured provider choice for a new worker. */
  providerOption?: boolean;
  /** Other floors' projects a new worker in its own worktree can work in too (see WorkerInfo.repos). */
  repoOptions?: { id: string; name: string }[];
  /** `to` is a worker id, or null for a new worker. */
  onSubmit(prompt: string, to: string | null, worktree: boolean, provider?: AgentProvider, model?: string, effort?: AgentEffort, repos?: string[], codex?: CodexChoice, profile?: WorkerProfile): Submission;
}

// Shared with the hire prompt, so the choice sticks either way.
const WT_KEY = 'agent-office.worktree';

export function openAsk(opts: AskOptions) {
  let to: string | null = opts.newDesk ? null : (opts.workers[0]?.id ?? null);
  const ta = h('textarea', { rows: opts.initial ? 9 : 5, placeholder: opts.placeholder ?? localText('What should the worker do?'), 'aria-label': localText('Prompt') }) as HTMLTextAreaElement;
  ta.value = opts.initial ?? '';
  const wtBox = h('input', { type: 'checkbox', id: 'ask-wt' }) as HTMLInputElement;
  try {
    wtBox.checked = localStorage.getItem(WT_KEY) === '1';
  } catch {
    // storage blocked
  }
  const wtRow = h('label.ask-wt', { for: 'ask-wt', title: localText('Isolate the new worker on its own branch so parallel workers never collide') }, wtBox, localText('🌿 Work in its own git worktree & branch'));
  const repos = repoPicker(opts.worktreeOption ? opts.repoOptions : undefined, wtBox);
  const provider: ProviderPicker | null = opts.providerOption ? providerPicker(store.project, 'ask-provider', localText('Worker'), { kind: 'hire', worktree: opts.worktreeOption ? wtBox : undefined }) : null;
  const submit = h('button.btn.primary', { type: 'submit' });

  const profile = opts.newDesk ? profileFields() : undefined;
  const choices = h('div.seg.ask-to');
  const pick = (id: string | null) => {
    to = id;
    for (const b of choices.children) b.classList.toggle('on', (b as HTMLElement).dataset.to === (id ?? ''));
    wtRow.classList.toggle('hidden', !!id || !opts.worktreeOption);
    repos.element?.classList.toggle('hidden', !!id);
    provider?.element.classList.toggle('hidden', !!id);
    profile?.element.classList.toggle('hidden', !!id);
    submit.textContent = id ? localText('Send ✨') : localText('Hire & start');
  };
  if (opts.newDesk) choices.append(h('button.btn', { type: 'button', 'data-to': '', onclick: () => pick(null) }, localText`✨ New worker · ${opts.newDesk}`));
  const recipients = opts.workers.map(w => {
    const name = h('span', { translate: 'no' });
    const status = h('small');
    const button = h('button.btn', { type: 'button', 'data-to': w.id, onclick: () => pick(w.id) },
      h('span.dot', { style: `background:${w.color}` }), name, status);
    choices.append(button);
    return () => {
      const live = store.workers.get(w.id);
      name.textContent = live ? workerLabel(live) : w.name;
      button.disabled = !live;
      button.title = localText`Type it into ${live?.name ?? w.name}'s prompt`;
      status.textContent = live ? STATUS_LABEL[live.status] ?? live.status : localText('gone');
    };
  });
  const refresh = () => recipients.forEach(update => update());
  refresh();

  const cancel = h('button.btn', { type: 'button' }, localText('Cancel'));
  const form = h(
    'form.modal.ask',
    { role: 'dialog', 'aria-label': opts.title },
    h('header', {}, h('h2', {}, opts.title)),
    h(
      'div.body',
      {},
      h('label', {}, localText('Send to')),
      choices,
      opts.context ? h('details.ask-context', {}, h('summary', {}, localText('The worker is told first…')), h('pre', {}, opts.context)) : null,
      h('label', { style: 'margin-top:14px' }, localText('Prompt')),
      dictateField(ta),
      profile?.element,
      provider?.element ?? null,
      wtRow,
      repos.element,
    ),
    h('footer', {}, h('span.grow', {}, localText('Enter to send · Shift+Enter for a new line')), cancel, submit),
  ) as HTMLFormElement;
  form.noValidate = true;
  pick(to);

  const modal = openModal(form, { onClose: store.on('workers', refresh) });
  cancel.addEventListener('click', () => modal.close());
  const send = () => {
    if (form.hasAttribute('aria-busy')) return;
    const text = ta.value.trim() ? ta.value : '';
    const optional = !to && !opts.context && !opts.initial && !!provider?.codex?.();
    if (!promptCheck(ta, text, optional)) return;
    if (opts.context && !promptCheck(ta, opts.context + '\n\n' + text)) return;
    const fields = !to ? profile?.value() : undefined;
    if (fields === false || !to && provider && !provider.valid()) return;
    if (!to && opts.worktreeOption) {
      try {
        localStorage.setItem(WT_KEY, wtBox.checked ? '1' : '0');
      } catch {
        // storage blocked
      }
    }
    finishSubmission(form, () => modal.close(), opts.onSubmit(
      opts.context ? `${opts.context}\n\n${text}` : text,
      to,
      !to && opts.worktreeOption && wtBox.checked,
      !to ? provider?.value() : undefined,
      !to ? provider?.model() : undefined,
      !to ? provider?.effort() : undefined,
      !to && opts.worktreeOption && wtBox.checked ? repos.value() : undefined,
      !to ? provider?.codex?.() : undefined,
      fields,
    ));
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    send();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });
  setTimeout(() => {
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, 30);
}
