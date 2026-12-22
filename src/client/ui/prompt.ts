import type { WorkerProfile } from '../../shared/worker-profile';
import type { WorkerInfo } from '../../shared/protocol';
import { profileFields } from './worker-profile';
import { finishSubmission, promptCheck, type Submission } from './native/prompt-check';
import { ui as localText, zh } from './language';
import type { CodexChoice } from '../../shared/codex-office';
import './prompt.css';
import type { AgentEffort, AgentProvider, LostBranch, ServerMsg, WorktreeCleanup, WorktreeState } from '../../shared/protocol';
import { h, openModal } from './dom';
import { store } from '../state';
import { providerPicker, type ProviderPicker } from './provider';
import { dictateField } from './dictate';

export interface PromptOptions {
  title: string;
  subtitle?: string;
  /** A prompt to a seated agent follows their live name while keeping the draft. */
  recipient?: { id: string; title(w: WorkerInfo): string; subtitle?(w: WorkerInfo): string | undefined };
  /** A warning over the prompt, e.g. that the machine is under pressure. */
  warning?: string;
  placeholder?: string;
  initial?: string;
  submitLabel?: string;
  /** Allow hiring a worker without an initial prompt (the direct hire flow). */
  allowEmpty?: boolean;
  /** Offer the "own git worktree" option (only when hiring a new worker). */
  worktreeOption?: boolean;
  /** Offer the configured agent provider choice (only when hiring a new worker). */
  providerOption?: boolean;
  /** Other floors' projects a new worker in its own worktree can work in too (see WorkerInfo.repos). */
  repoOptions?: { id: string; name: string }[];
  onSubmit(text: string, opts: { worktree: boolean; profile?: WorkerProfile; codex?: CodexChoice; provider?: AgentProvider; model?: string; effort?: AgentEffort; repos: string[] }): Submission;
}

const WT_KEY = 'agent-office.worktree';
/** Whether the last hire asked for its own git worktree (the Ask window shares the choice). */
export function worktreePref(): boolean {
  try {
    return localStorage.getItem(WT_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Hiring across repositories: other floors' projects the new worker takes on too, each in a worktree
 * of its own on the same branch. That needs a worktree of its own here, so picking one ticks `wtBox`
 * and unticking that clears them.
 */
export function repoPicker(options: { id: string; name: string }[] | undefined, wtBox: HTMLInputElement): { element: HTMLElement | null; value(): string[] } {
  const picks = (options ?? []).map((r) => {
    const box = h('input', { type: 'checkbox', value: r.id, onchange: () => box.checked && (wtBox.checked = true, wtBox.dispatchEvent(new Event('change'))) }) as HTMLInputElement;
    return { id: r.id, box, el: h('label.repo-pick', { title: localText`A worktree of ${r.name} too, on the same branch, with a pull request of its own` }, box, r.name) };
  });
  if (!picks.length) return { element: null, value: () => [] };
  wtBox.addEventListener('change', () => {
    if (!wtBox.checked) for (const p of picks) p.box.checked = false;
  });
  return {
    element: h('div.repo-picks', { role: 'group', 'aria-label': localText('Other projects to work in') }, h('span', {}, localText('🗂️ Also work in')), ...picks.map((p) => p.el)),
    value: () => picks.filter((p) => p.box.checked).map((p) => p.id),
  };
}

export function openPrompt(opts: PromptOptions) {
  const ta = h('textarea', { rows: 7, placeholder: opts.placeholder ?? localText('What should the worker work on?'), 'aria-label': localText('Prompt') }) as HTMLTextAreaElement;
  ta.value = opts.initial ?? '';
  const wtBox = h('input', { type: 'checkbox', id: 'wt-toggle' }) as HTMLInputElement;
  wtBox.checked = worktreePref();
  const wtRow = opts.worktreeOption
    ? h(
        'label',
        { for: 'wt-toggle', style: 'display:flex;gap:8px;align-items:center;margin:10px 0 0;font-weight:700;cursor:pointer', title: localText('Isolate this worker on its own branch so parallel workers never collide') },
        wtBox,
        localText('🌿 Work in its own git worktree & branch'),
    )
    : null;
  const repos = repoPicker(opts.worktreeOption ? opts.repoOptions : undefined, wtBox);
  const provider: ProviderPicker | null = opts.providerOption ? providerPicker(store.project, 'prompt-provider', localText('Worker'), { kind: 'hire', worktree: opts.worktreeOption ? wtBox : undefined }) : null;
  const profile = opts.providerOption ? profileFields() : undefined;
  const heading = h('h2', {}, opts.title);
  const subtitle = h('p', { style: 'margin:0 0 10px;font-weight:700;color:var(--muted)' }, opts.subtitle);
  const submit = h('button.btn.primary', { type: 'submit' }, opts.submitLabel ?? localText('Send ✨'));
  const cancel = h('button.btn', { type: 'button' }, localText('Cancel'));
  const form = h(
    'form.modal',
    { role: 'dialog', 'aria-label': opts.title },
    h('header', {}, heading),
    h('div.body', {}, opts.warning ? h('p.setting-note.bad', { style: 'margin:0 0 10px', role: 'alert' }, opts.warning) : null, opts.subtitle ? subtitle : null, dictateField(ta), profile?.element, provider?.element ?? null, wtRow, repos.element),
    h('footer', {}, h('span.grow', {}, localText('Enter to send · Shift+Enter for a new line')), cancel, submit),
  ) as HTMLFormElement;
  form.noValidate = true;

  const recipient = opts.recipient;
  const off = recipient && store.on('workers', () => {
    const live = store.workers.get(recipient.id);
    if (!live) { submit.disabled = true; return; }
    heading.textContent = recipient.title(live);
    form.setAttribute('aria-label', heading.textContent);
    subtitle.textContent = recipient.subtitle?.(live) ?? '';
  });
  const modal = openModal(form, { onClose: off });
  cancel.addEventListener('click', () => modal.close());
  const send = () => {
    if (form.hasAttribute('aria-busy')) return;
    const text = ta.value.trim() ? ta.value : '';
    if (!promptCheck(ta, text, opts.allowEmpty || !!provider?.codex?.()?.sessionId)) return;
    const fields = profile?.value();
    if (fields === false || provider && !provider.valid()) return;
    if (opts.worktreeOption) {
      try {
        localStorage.setItem(WT_KEY, wtBox.checked ? '1' : '0');
      } catch {
        // storage blocked
      }
    }
    const worktree = !!opts.worktreeOption && wtBox.checked;
    finishSubmission(form, () => modal.close(), opts.onSubmit(text, { worktree, profile: fields, codex: provider?.codex?.(), provider: provider?.value(), model: provider?.model(), effort: provider?.effort(), repos: worktree ? repos.value() : [] }));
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

export function confirmDialog(title: string, body: string, confirmLabel: string, onConfirm: () => void) {
  const yes = h('button.btn.danger', { type: 'button' }, confirmLabel);
  const no = h('button.btn', { type: 'button' }, localText('Never mind'));
  const el = h('div.modal', { role: 'alertdialog', 'aria-label': title }, h('header', {}, h('h2', {}, title)), h('div.body', {}, h('p', { style: 'margin:0;font-weight:700' }, body)), h('footer', {}, no, yes));
  const modal = openModal(el);
  no.addEventListener('click', () => modal.close());
  yes.addEventListener('click', () => {
    modal.close();
    onConfirm();
  });
  setTimeout(() => no.focus(), 30);
}

export interface SendHomeOptions {
  workerId: string;
  name: string;
  /** The desk's label. */
  where: string;
  worktree: { path: string; branch: string };
  /** A worker across repositories: the folders of its workspace, its own floor's first (see WorkerInfo.repos). */
  repos?: string[];
  /** Asks the office what the worktree holds; the answer comes back through routeWorktreeMessage. */
  ask(): void;
  onConfirm(cleanup: WorktreeCleanup): void;
}

/** Whoever is waiting to hear what a worker's worktree holds, by worker id. */
const worktreeChecks = new Map<string, (state: WorktreeState) => void>();

export function routeWorktreeMessage(msg: ServerMsg) {
  if (msg.t !== 'worker.worktree') return;
  worktreeChecks.get(msg.workerId)?.(msg.state);
  worktreeChecks.delete(msg.workerId);
}

function inspectWorktree(workerId: string, ask: () => void): Promise<WorktreeState> {
  return new Promise((resolve) => {
    worktreeChecks.set(workerId, resolve);
    ask();
    setTimeout(() => {
      if (worktreeChecks.get(workerId) !== resolve) return;
      worktreeChecks.delete(workerId);
      resolve({ exists: true, dirty: 0, ahead: 0, unpushed: 0, error: localText('the office did not answer') });
    }, 8000);
  });
}

const CLEANUP_LABEL: Record<WorktreeCleanup, string> = {
  all: localText('Send home & delete both'),
  worktree: localText('Send home & delete worktree'),
  keep: localText('Send home'),
};

/**
 * Sending home a worker that has its own worktree: pick what becomes of the worktree and its branch.
 * Opens on "keep" while the office checks the worktree, then suggests deleting when nothing would be lost.
 */
export function sendHomeDialog(opts: SendHomeOptions) {
  const { branch, path } = opts.worktree;
  const across = opts.repos && opts.repos.length > 1 ? opts.repos : undefined;
  const choices: [WorktreeCleanup, string, string][] = across
    ? [
        ['all', localText('Delete the worktrees and their branch'), localText`Removes its worktrees of ${across.join(', ')}, and ${branch} in each.`],
        ['worktree', localText('Delete the worktrees, keep the branch'), localText`${branch} stays in each for a pull request or a later checkout.`],
        ['keep', localText('Keep them all'), localText('Leaves everything as it is; agent-office prune in each project tidies up later.')],
      ]
    : [
        ['all', localText('Delete the worktree and its branch'), localText`Removes ${path} and ${branch}.`],
        ['worktree', localText('Delete the worktree, keep the branch'), localText`${branch} stays for a pull request or a later checkout.`],
        ['keep', localText('Keep both'), localText('Leaves everything as it is; agent-office prune tidies up later.')],
      ];
  const radios = new Map<WorktreeCleanup, HTMLInputElement>();
  let touched = false;
  const yes = h('button.btn.danger', { type: 'submit' }, CLEANUP_LABEL.keep);
  const chosen = (): WorktreeCleanup => [...radios].find(([, r]) => r.checked)?.[0] ?? 'keep';
  const pick = (c: WorktreeCleanup) => {
    radios.get(c)!.checked = true;
    yes.textContent = CLEANUP_LABEL[c];
  };
  const list = h(
    'div.choices',
    {},
    ...choices.map(([value, title, sub]) => {
      const r = h('input', {
        type: 'radio',
        name: 'cleanup',
        value,
        onchange: () => {
          touched = true;
          yes.textContent = CLEANUP_LABEL[chosen()];
        },
      }) as HTMLInputElement;
      radios.set(value, r);
      return h('label.choice', {}, r, h('span', {}, title, h('small', {}, sub)));
    }),
  );
  const status = h('p.wt-status', {}, localText`Checking what ${branch} holds…`);
  const no = h('button.btn', { type: 'button' }, localText('Never mind'));
  const form = h(
    'form.modal',
    { role: 'dialog', 'aria-label': localText`Send ${opts.name} home?` },
    h('header', {}, h('h2', {}, localText`Send ${opts.name} home?`)),
    h(
      'div.body',
      {},
      h('p', { style: 'margin:0 0 12px;font-weight:700' }, localText`This stops the session at ${opts.where} for everyone and frees the desk. ${opts.name} worked ${across ? localText`in worktrees of ${across.join(', ')}, each` : localText('in its own worktree')} on 🌿 ${branch}:`),
      list,
      status,
    ),
    h('footer', {}, no, yes),
  ) as HTMLFormElement;
  pick('keep');
  const modal = openModal(form);
  no.addEventListener('click', () => modal.close());
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const cleanup = chosen();
    modal.close();
    opts.onConfirm(cleanup);
  });
  void inspectWorktree(opts.workerId, opts.ask).then((s) => {
    if (!form.isConnected) return;
    // Across repositories, a line for each worktree, named.
    const each = s.repos?.length ? s.repos.map((r) => describeState(r.state, branch, `${r.name}: `)) : [describeState(s, branch)];
    const lines = each.flatMap((d) => d.lines);
    const risky = each.some((d) => d.risky);
    if (s.repos?.length && s.error && !lines.length) lines.push(localText`Couldn't check the worktrees: ${s.error}.`);
    status.replaceChildren(...lines.flatMap((l, i) => (i ? [h('br'), l] : [l])));
    status.classList.toggle('warn', risky || (!!s.error && !s.repos?.length));
    if (!touched) pick(risky ? 'keep' : 'all');
  });
  setTimeout(() => yes.focus(), 30);
}

export interface LostWorktreeOptions {
  name: string;
  worktree: { path: string; branch: string };
  lost: { branch: LostBranch };
  /** A worker across repositories: its workspace folder, deleted with every worktree in it. */
  workspace?: string;
  /** The other workers on the floor whose worktrees were deleted too. */
  others: string[];
  /** Its process is still running, in the deleted folder: its terminal is there to look at. */
  openTerminal?: () => void;
  /** Puts the folder back, for `all` the others' too. */
  rebuild(all: boolean): void;
  sendHome(): void;
}

/**
 * A worker whose worktree was deleted outside agent-office (see WorkerInfo.lost): says what happened
 * and what's left, and puts it back (every lost worker's at once, when there are more), or sends it home.
 */
export function lostWorktreeDialog(opts: LostWorktreeOptions) {
  const { name, others } = opts;
  const { branch } = opts.worktree;
  const folder = opts.workspace ?? opts.worktree.path;
  const title = localText`🌿 ${name}'s worktree was deleted`;
  const what = {
    here: localText`Its branch 🌿 ${branch} is still here. Rebuilding checks it out again in the same place, and ${name} carries on its conversation; only uncommitted changes went with the folder.`,
    origin: localText`Its branch 🌿 ${branch} was deleted too, but it had been pushed: rebuilding checks origin's copy out again in the same place, and ${name} carries on its conversation.`,
    gone: localText`Its branch 🌿 ${branch} was deleted too and was never pushed, so the work on it is gone. Rebuilding makes the branch again from where it started, and ${name} carries on its conversation.`,
  }[opts.lost.branch];
  const one = h('button.btn.primary', { type: 'button' }, localText('Rebuild worktree'));
  const all = others.length ? h('button.btn', { type: 'button' }, localText`Rebuild all ${others.length + 1}`) : null;
  const home = h('button.btn.danger', { type: 'button' }, localText('Send home…'));
  const look = opts.openTerminal ? h('button.btn', { type: 'button' }, localText('Open terminal')) : null;
  const el = h(
    'div.modal.lost-worktree',
    { role: 'alertdialog', 'aria-label': title },
    h('header', {}, h('h2', {}, title)),
    h(
      'div.body',
      {},
      h('p', { style: 'margin:0 0 10px;font-weight:700' }, localText`${folder} was deleted outside agent-office, so ${name} ${opts.openTerminal ? localText('is running in a folder that no longer exists') : localText("can't start there")}.`),
      h('p.wt-status', { style: 'margin:0' }, what),
      others.length ? h('p.wt-status.warn', {}, localText`${plural(others.length, localText('other worker'))} on this floor lost ${others.length === 1 ? localText('its worktree') : localText('their worktrees')} too: ${others.join(', ')}.`) : null,
    ),
    h('footer', {}, home, h('span.grow'), look, all, one),
  );
  const modal = openModal(el);
  const then = (fn: () => void) => () => {
    modal.close();
    fn();
  };
  one.addEventListener('click', then(() => opts.rebuild(false)));
  all?.addEventListener('click', then(() => opts.rebuild(true)));
  home.addEventListener('click', then(opts.sendHome));
  if (look) look.addEventListener('click', then(opts.openTerminal!));
  setTimeout(() => one.focus(), 30);
}

/** What deleting one worktree (and its branch) would lose, in a line or two for the send-home dialog. */
function describeState(s: WorktreeState, branch: string, prefix = ''): { lines: string[]; risky: boolean } {
  if (s.error) return { lines: [localText`${prefix}Couldn't check the worktree: ${s.error}.`], risky: true };
  const lines: string[] = [];
  let risky = false;
  if (!s.exists) lines.push(localText`${prefix}The worktree folder is already gone.`);
  if (s.dirty) {
    lines.push(localText`⚠️ ${prefix}${plural(s.dirty, localText('uncommitted change'))} in the worktree — deleting it loses them.`);
    risky = true;
  }
  if (s.unpushed) {
    lines.push(localText`⚠️ ${prefix}${plural(s.unpushed, 'commit')} on ${branch} that no remote has — deleting the branch loses them.`);
    risky = true;
  } else if (s.ahead) lines.push(localText`${prefix}${plural(s.ahead, 'commit')} on ${branch}, all pushed or merged.`);
  if (!lines.length) lines.push(localText`${prefix}Nothing on the branch yet and a clean worktree: safe to delete.`);
  return { lines, risky };
}

function plural(count: number, noun: string) {
  if (zh()) return count + ' ' + (noun === 'commit' ? '個提交' : noun);
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
