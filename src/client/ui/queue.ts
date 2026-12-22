import { promptCheck } from './native/prompt-check';
import { ui as localText } from './language';
import './queue.css';
import { bi, modeName, phaseLabel } from './native/api';
import { submitToQueue } from './native/queue-receipt';
import { zh } from './language';
import { notice as translate } from './notices';
import type { AgentProvider, QueueTask, Usage } from '../../shared/protocol';
import type { Net } from '../net';
import { store } from '../state';
import { h, openModal, timeAgo, STATUS_LABEL, toast } from './dom';
import { confirmDialog } from './prompt';
import { providerPicker, providerLabel, providerUsageState, providerWaitingLabel, resolvedProvider, modelBadge } from './provider';
import { officeFull } from '../../shared/machine';
import { dictateField } from './dictate';

export interface QueueActions {
  openTerminal(workerId: string): void;
}

/** The queue task's name, linked to its GitHub issue when it has one. */
function taskTitle(t: QueueTask): HTMLElement {
  if (t.issue === undefined) return h('div.queue-title', { title: t.prompt }, t.title);
  const issue = store.issues.items.find((i) => i.number === t.issue);
  const text = t.title.startsWith(`#${t.issue}`) ? t.title : `#${t.issue} ${t.title}`;
  return h('div.queue-title', { title: t.prompt }, issue ? h('a', { href: issue.url, target: '_blank', rel: 'noopener' }, text) : text);
}

function outcome(t: QueueTask): string {
  switch (t.outcome) {
    case 'done':
      if (!t.branch && !t.issue && !t.pr) return bi('已完成', 'Finished');
      if (zh()) return t.pr ? '已完成' : '已完成，尚未找到 PR';
      return t.pr ? 'finished' : 'finished, no PR found yet';
    case 'exited':
      if (zh()) return t.error ? `已停止：${translate(t.error)}` : '完成前已停止';
      return t.error ? `stopped: ${t.error}` : 'stopped before finishing';
    case 'killed':
      return zh() ? '已解雇' : 'sent home';
    case 'cancelled':
      return zh() ? '已取消' : 'cancelled';
    case 'failed':
      if (!t.error) return zh() ? '任務失敗' : 'Task failed';
      return zh() ? `任務失敗：${translate(t.error)}` : `Task failed: ${t.error}`;
    default:
      return '';
  }
}

export function openQueue(net: Net, actions: QueueActions) {
  const body = h('div.body.queue');
  const close = h('button.btn.close', { 'aria-label': localText('Close') }, '✕');
  const limitValue = h('b');
  const minus = h('button.btn', { type: 'button', title: localText('Fewer workers at once'), 'aria-label': localText('Fewer workers at once') }, '−');
  const plus = h('button.btn', { type: 'button', title: localText('More workers at once'), 'aria-label': localText('More workers at once') }, '+');
  const limit = h('div.queue-limit', { title: localText('How many workers the queue keeps busy at once. 0 pauses it.') }, localText('Workers at once'), minus, limitValue, plus);
  minus.addEventListener('click', () => net.send({ t: 'queue.limit', maxWorkers: store.queue.maxWorkers - 1 }));
  plus.addEventListener('click', () => net.send({ t: 'queue.limit', maxWorkers: store.queue.maxWorkers + 1 }));
  const el = h(
    'div.modal',
    { role: 'dialog', 'aria-label': localText('Task queue'), style: 'width:min(800px,100%)' },
    h('header', {}, h('h2', {}, localText('📋 Task queue')), limit, close),
    body,
    h('footer', {}, h('span.grow', {}, localText('The queue keeps going while you are away. Set “workers at once” to 0 to pause it.'))),
  );

  const ta = h('textarea', { rows: 2, placeholder: localText('Describe a task for the next free worker…'), 'aria-label': localText('New task') }) as HTMLTextAreaElement;
  const provider = providerPicker(store.project, 'queue-provider', localText('Worker'), { kind: 'queue' });
  const addBtn = h('button.btn.primary', { type: 'submit' }, localText('Add to queue'));
  const form = h('form.queue-add', {}, dictateField(ta), provider.element, addBtn) as HTMLFormElement;
  form.noValidate = true;
  const submit = async () => {
    if (addBtn.disabled) return;
    const text = ta.value.trim() ? ta.value : '';
    if (!promptCheck(ta, text)) return;
    if (!provider.valid()) return;
    const permission = provider.codex?.()?.permission;
    if (permission === 'full') return;
    const msg = { t: 'queue.add' as const, permission, prompt: text, provider: provider.value(), model: provider.model(), effort: provider.effort() };
    if (!store.project?.nativeCodex) { net.send(msg); ta.value = ''; return; }
    addBtn.disabled = ta.disabled = true;
    try {
      const saved = await submitToQueue(net, msg);
      if (saved === true && ta.value === text) ta.value = '';
      if (saved === undefined) toast(bi('無法確認是否已加入佇列。已保留輸入，請先核對清單再重試。', 'Not confirmed. Draft kept. Check the queue before retrying.'), 'warn');
    } finally { addBtn.disabled = ta.disabled = false; }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });

  const section = (title: string, tasks: QueueTask[], extra?: HTMLElement) => {
    if (!tasks.length) return null;
    return h('div', {}, h('h4', {}, title, h('span.count', {}, String(tasks.length)), extra ?? null), h('ul.queue-list', {}, ...tasks.map(row)));
  };

  const row = (t: QueueTask): HTMLElement => {
    const w = t.workerId ? store.workers.get(t.workerId) : undefined;
    const meta: string[] = [];
    const buttons: HTMLElement[] = [];
    const badge = modelBadge(t.provider, t.model, t.effort);
    const model = badge ? localText` · initial: ${badge}` : '';
    const usageSuffix = (provider: AgentProvider | undefined, usage?: Usage) => {
      const state = providerUsageState(provider, store.project, usage);
      if (state === 'untracked') return localText(' · usage untracked');
      if (state !== 'waiting') return '';
      const waiting = providerWaitingLabel(provider, store.project);
      return waiting ? ` · ${waiting}` : '';
    };
    if (t.status === 'running' && w?.native) meta.push(phaseLabel(w.native));
    else if (t.permission) meta.push(modeName(t.permission));
    let pos: string | null = null;
    if (t.status === 'running') {
      const selectedProvider = providerLabel(t.provider ?? w?.provider, store.project);
      const current = w && modelBadge(w.provider, w.model, w.effort, w.usage?.model);
      meta.push(`⚙️ ${selectedProvider}${current ? ` · ${current}` : model}${usageSuffix(t.provider ?? w?.provider, w?.usage)}`);
      meta.push(`${w?.name ?? t.workerName ?? localText('a worker')} · ${w ? STATUS_LABEL[w.status] ?? w.status : localText('gone')}`);
      if (t.branch) meta.push(`🌿 ${t.branch}`);
      if (t.startedAt) meta.push(localText`started ${timeAgo(t.startedAt)}`);
      meta.push(localText`by ${t.addedBy}`);
      if (w) {
        buttons.push(h('button.btn', { type: 'button', onclick: () => actions.openTerminal(w.id) }, localText('🖥️ Terminal')));
        buttons.push(
          h('button.btn', {
            type: 'button',
            title: localText('Send the worker home; the task counts as stopped'),
            onclick: () => confirmDialog(localText`Stop ${w.name}?`, localText`This sends ${w.name} home and stops the task. You can requeue it afterwards.`, localText('Stop'), () => net.send({ t: 'worker.kill', workerId: w.id })),
          }, localText('⏹ Stop')),
        );
      }
    } else if (t.status === 'queued') {
      const queued = store.queue.tasks.filter((x) => x.status === 'queued');
      const i = queued.indexOf(t);
      pos = String(i + 1);
      meta.push(`⚙️ ${providerLabel(t.provider, store.project)}${model}${usageSuffix(t.provider, w?.usage)}`);
      meta.push(localText`added by ${t.addedBy} ${timeAgo(t.addedAt)}`);
      buttons.push(h('button.btn', { type: 'button', title: localText('Move up'), 'aria-label': localText('Move up'), disabled: i === 0, onclick: () => net.send({ t: 'queue.move', taskId: t.id, delta: -1 }) }, '↑'));
      buttons.push(h('button.btn', { type: 'button', title: localText('Move down'), 'aria-label': localText('Move down'), disabled: i === queued.length - 1, onclick: () => net.send({ t: 'queue.move', taskId: t.id, delta: 1 }) }, '↓'));
      buttons.push(h('button.btn', { type: 'button', title: localText('Remove from the queue'), 'aria-label': localText('Remove'), onclick: () => net.send({ t: 'queue.remove', taskId: t.id }) }, '✕'));
    } else {
      meta.push(`⚙️ ${providerLabel(t.provider, store.project)}${model}${usageSuffix(t.provider, w?.usage)}`);
      meta.push(outcome(t));
      if (t.workerName) meta.push(t.workerName);
      if (t.branch) meta.push(`🌿 ${t.branch}`);
      if (t.finishedAt) meta.push(timeAgo(t.finishedAt));
      if (t.pr) buttons.push(h('a.btn', { href: t.pr.url, target: '_blank', rel: 'noopener', title: t.pr.title }, localText`🔀 PR #${t.pr.number}${t.pr.state === 'MERGED' ? ' ✓' : t.pr.state === 'DRAFT' ? localText(' (draft)') : ''}`));
      if (w) buttons.push(h('button.btn', { type: 'button', onclick: () => actions.openTerminal(w.id) }, localText('🖥️ Terminal')));
      buttons.push(h('button.btn', { type: 'button', title: localText('Put it back on the queue'), onclick: () => net.send({ t: 'queue.retry', taskId: t.id }) }, localText('↻ Requeue')));
      buttons.push(h('button.btn', { type: 'button', title: localText('Forget it'), 'aria-label': localText('Remove'), onclick: () => net.send({ t: 'queue.remove', taskId: t.id }) }, '✕'));
    }
    return h(
      'li',
      { class: t.status },
      pos ? h('span.pos', {}, pos) : null,
      h('div.queue-main', {}, taskTitle(t), h('div.queue-meta', {}, meta.join(' · '))),
      h('div.queue-actions', {}, ...buttons),
    );
  };

  // The form stays put and only the list below it re-renders, so worker updates don't pull focus out of the textarea.
  const list = h('div');
  body.append(form, list);

  const render = () => {
    const q = store.queue;
    limitValue.textContent = q.maxWorkers === 0 ? localText('Paused') : String(q.maxWorkers);
    minus.toggleAttribute('disabled', q.maxWorkers <= 0);
    const running = q.tasks.filter((t) => t.status === 'running');
    const queued = q.tasks.filter((t) => t.status === 'queued');
    const done = q.tasks.filter((t) => t.status === 'done').slice().reverse();
    const m = store.machine;
    const parts: (HTMLElement | null)[] = [
      q.storagePending ? h('p.native-danger', {role:'alert'}, bi(
        '佇列變更尚未儲存，已暫停派工。請勿重新啟動。檢查磁碟空間和寫入權限後，辦公室會自動重試存檔。',
        'Queue changes are not saved. New assignments are paused. Do not restart. Check disk space and access. Office will retry saving.'
      )) : null,
      !store.project?.branch ? h('p.note', {}, bi(
        '有空位時，佇列會依序雇用新員工。手動雇用的員工不計入這裡的並行人數。此樓層不會建立 Git 工作樹。',
        'The queue hires a new worker for each task when a seat is free. Manual hires do not count toward this limit. This floor does not create Git worktrees.'
      )) : h(
        'p.note',
        {},
        localText('Or open the 📌 Issues board and click '),
        h('b', {}, localText('Add to queue')),
        localText(' on an issue. Whenever a desk is free and fewer than '),
        h('b', {}, q.maxWorkers === 0 ? '0' : String(q.maxWorkers)),
        localText(" of its tasks are running, the next task gets a fresh worker in its own git worktree (workers you hire yourself don't count). Issues are assigned on GitHub when they start, and the pull request is linked when it shows up."),
      ),
      queued.length && officeFull(m)
        ? h('p.note', {}, localText`⏸ The office is at its limit of ${m.limit} worker${m.limit === 1 ? '' : 's'}, so the next task waits until one goes home. A queue worker that's finished goes home by itself to make room.`)
        : null,
      section(localText('🤖 Working on it'), running),
      section(localText('⏳ Up next'), queued),
      section(localText('✅ Finished'), done, h('button.btn', { type: 'button', onclick: () => net.send({ t: 'queue.clear' }) }, localText('Clear'))),
      running.length + queued.length + done.length ? null : h('div.queue-empty', {}, localText('Nothing on the queue yet.')),
    ];
    list.replaceChildren(...parts.filter((n): n is HTMLElement => n !== null));
  };

  // The machine reports every few seconds; only a change to whether the office is full shows here.
  let full = '';
  const machineChanged = () => {
    const k = `${officeFull(store.machine)}|${store.machine.limit}`;
    if (k === full) return;
    full = k;
    render();
  };
  const unsubs = [store.on('queue', render), store.on('workers', render), store.on('issues', render), store.on('machine', machineChanged)];
  const tick = setInterval(render, 30_000);
  const modal = openModal(el, {
    doing: localText('📥 at the queue'),
    onClose: () => {
      unsubs.forEach((u) => u());
      clearInterval(tick);
    },
  });
  close.addEventListener('click', () => modal.close());
  render();
  setTimeout(() => ta.focus(), 30);
}
