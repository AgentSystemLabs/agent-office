import './task-cards.css';
import { TASK_CARD_LIMITS as limits, type TaskCard, type TaskCardAction, type TaskCardsClientMsg, type TaskCardSummary } from '../../../shared/protocol/task-cards';
import type { WorkerInfo } from '../../../shared/protocol';
import { isAsleep } from '../../../shared/status';
import type { Net } from '../../net';
import { waitingInOrder } from '../../nextup';
import { store } from '../../state';
import { h, toast } from '../../ui/dom';

const actionText = { created: 'Created', note: 'Update', handoff: 'Handoff', block: 'Block', finish: 'Complete', resume: 'Reopen' };
const statusText = { active: 'In progress', blocked: 'Blocked', done: 'Complete' };
const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const button = (text: string, onclick: () => void) => h('button.btn', { type: 'button', onclick }, text);

interface Actions {
  openWorker(id: string): void;
  meeting(preset?: { title: string; prompt: string }): void;
}

export function mountTaskCards(net: Net, main: HTMLElement, actions: Actions) {
  const section = h('section.task-space', { id: 'coordination', 'aria-label': 'Project coordination', hidden: true });
  const title = h('h2', {}, 'Coordination');
  const cardsTab = button('Task cards', () => show('cards'));
  const attentionTab = button('Attention', () => show('attention'));
  const meeting = button('Meeting room', () => actions.meeting());
  const body = h('div.task-body');
  const nav = h('div.task-tabs', {}, cardsTab, attentionTab, meeting);
  section.append(h('header.task-header', {}, title, nav), body);
  const jump = h('a.btn.task-jump', { href: '#coordination', hidden: true }, 'Coordination');
  document.querySelector('.lite-bar')?.append(jump);
  main.after(section);

  let pane: 'cards' | 'attention' = 'cards';
  let cards: TaskCardSummary[] = [];
  let selected: string | undefined;
  let card: TaskCard | undefined;
  let drafting = false;
  let parentId: string | undefined;
  let pending = false;
  let workers = [...store.workers.values()];

  const label = (w: WorkerInfo) => store.floorPlan.labels[w.deskId]?.text || w.name;
  function setPending(value: boolean) {
    pending = value;
    for (const field of body.querySelectorAll<HTMLFieldSetElement>('fieldset')) field.disabled = value || !net.up;
  }

  function send(message: TaskCardsClientMsg) {
    if (!net.up || pending) return;
    setPending(true);
    net.send(message);
  }

  function show(next: typeof pane) {
    pane = next;
    render();
  }

  function open(id: string) {
    selected = id;
    card = undefined;
    drafting = false;
    show('cards');
    net.send({ t: 'taskCards.open', id });
  }

  function choices(select: HTMLSelectElement, except?: string) {
    const picked = select.value;
    select.replaceChildren(h('option', { value: '' }, 'Choose a worker'),
      ...workers.filter((w) => w.id !== except).map((w) => h('option', { value: w.id }, label(w))));
    if ([...select.options].some((option) => option.value === picked)) select.value = picked;
  }

  function creationForm() {
    const name = h('input', { type: 'text', required: true, maxlength: limits.title });
    const brief = h('textarea', { required: true, maxlength: limits.brief, rows: 4 });
    const skills = h('input', { type: 'text', maxlength: limits.skills, placeholder: 'Approved skill names or paths' });
    const owner = h('select', { required: true, 'aria-label': 'Owner', 'data-task-owner': '' });
    choices(owner);
    const fields = h('fieldset', { disabled: pending || !net.up },
            parentId ? h('p.task-meta', {}, 'Subtask of ' + cards.find((item) => item.id === parentId)?.title) : null,
      h('label', {}, 'Task title', name), h('label', {}, 'Goal and acceptance criteria', brief),
      h('label', {}, 'Owner', owner), h('label', {}, 'Skills (optional)', skills),
      h('div.task-actions', {}, h('button.btn.primary', { type: 'submit' }, 'Create card'), button('Cancel', () => {
        drafting = false;
        render();
      })));
    const form = h('form.task-form', { onsubmit: (event) => {
      event.preventDefault();
      if (store.floor) send({ t: 'taskCards.create', floor: store.floor, title: name.value, brief: brief.value, workerId: owner.value, parentId, skills: skills.value });
    } }, fields);
    return form;
  }

  function activityForm(task: TaskCard) {
    const available: TaskCardAction[] = task.status === 'active' ? ['note', 'handoff', 'block', 'finish']
      : task.status === 'blocked' ? ['note', 'handoff', 'resume'] : ['resume'];
    const kind = h('select', { 'aria-label': 'Activity' }, ...available.map((action) => h('option', { value: action }, actionText[action])));
    const owner = h('select', { 'aria-label': 'Next owner', 'data-task-owner': '', 'data-exclude': task.owner.id });
    choices(owner, task.owner.id);
    const destination = h('label', { hidden: true }, 'Next owner', owner);
    kind.addEventListener('change', () => {
      destination.hidden = kind.value !== 'handoff';
      owner.required = !destination.hidden;
    });
    const note = h('textarea', { required: true, maxlength: limits.note, rows: 2 });
    const evidence = h('input', { type: 'text', maxlength: limits.evidence, placeholder: 'PR, file path or test result' });
    const fields = h('fieldset', { disabled: pending || !net.up },
      h('label', {}, 'Activity', kind), destination, h('label', {}, 'Note', note),
      h('label', {}, 'Evidence (optional)', evidence), h('button.btn.primary', { type: 'submit' }, 'Save activity'));
    return h('form.task-form', { onsubmit: (event) => {
      event.preventDefault();
      if (!store.floor) return;
      const action = kind.value as TaskCardAction;
      send({ t: 'taskCards.change', floor: store.floor, id: task.id, revision: task.revision, action,
        workerId: action === 'handoff' ? owner.value : undefined, note: note.value, evidence: evidence.value });
    } }, fields);
  }

  function detail(task: TaskCard) {
    const currentOwner = workers.find((w) => w.id === task.owner.id);
    const last = task.history.at(-1);
    const copy = button('Copy brief', () => {
      const handoff = [...task.history].reverse().find((entry) => entry.action === 'handoff');
      const text = [task.title, task.brief, task.skills && 'Skills to consult: ' + task.skills,
        handoff && 'Handoff to ' + handoff.to?.name + '\n' + handoff.note,
        handoff?.evidence,
        last && last !== handoff && last.note,
        last !== handoff && last?.evidence].filter(Boolean).join('\n\n');
      void navigator.clipboard.writeText(text).then(() => toast('Task brief copied.')).catch(() => toast('Could not copy the brief.', 'warn'));
    });
    return h('article.task-detail', {},
      h('div.task-detail-head', {}, h('div', {}, h('h3', {}, task.title),
        h('p.task-meta', {}, (currentOwner ? label(currentOwner) : task.owner.name) + ' · ' + statusText[task.status])),
      button('Back to cards', () => { selected = undefined; card = undefined; render(); })),
      task.parentId ? button('Parent task', () => open(task.parentId!)) : null,
      h('p.task-brief', {}, task.brief),
      task.skills ? h('p.task-meta', {}, 'Skills: ' + task.skills) : null,
      h('ul.task-list', {}, ...cards.filter((item) => item.parentId === task.id).map((item) =>
        h('li', {}, button(item.title, () => open(item.id)), h('span.task-meta', {}, item.owner.name + ' · ' + statusText[item.status])))),
            h('div.task-actions', {}, copy,
        button('Meet about task', () => actions.meeting({ title: task.title, prompt: task.brief })),
        task.status !== 'done' ? button('New subtask', () => { parentId = task.id; drafting = true; render(); }) : null,
        currentOwner ? button('Open owner’s desk', () => actions.openWorker(currentOwner.id)) : h('span.task-meta', {}, 'Owner’s desk is unavailable.')),
      h('h4', {}, 'Activity history'),
      h('ol.task-log', {}, ...[...task.history].reverse().map((entry) =>
        h('li', {}, h('div.task-event', {}, h('strong', {}, actionText[entry.action] + (entry.to ? ' → ' + entry.to.name : '')),
          h('time.task-meta', { datetime: new Date(entry.at).toISOString() }, dateLabel.format(entry.at) + ' · ' + entry.by)),
        entry.note ? h('p', {}, entry.note) : null, entry.evidence ? h('p.task-meta', {}, entry.evidence) : null))),
      activityForm(task));
  }

  function attention() {
    const unseen = waitingInOrder(workers);
    const waiting = [...unseen, ...workers.filter((w) => w.status === 'needs_input' && !unseen.some((item) => item.id === w.id))];
    // An offline desk only needs attention here when it owns unfinished work.
    const assigned = new Set(cards.filter((item) => item.status !== 'done').map((item) => item.owner.id));
    const asleep = workers.filter((w) => assigned.has(w.id) && isAsleep(w.status));
    const blocked = cards.filter((item) => item.status === 'blocked' || (item.status === 'active' && !workers.some((w) => w.id === item.owner.id)));
    const entries = [...waiting, ...asleep].map((w) => ({
      name: label(w),
      reason: w.status === 'needs_input' ? 'Needs input' : w.status === 'done' ? 'Result ready' : 'Resume session',
      act: () => actions.openWorker(w.id),
    }));
    return [...entries, ...blocked.map((item) => ({
      name: item.title, reason: item.status === 'blocked' ? 'Task blocked' : 'Owner’s desk unavailable', act: () => open(item.id),
    }))];
  }

  function render() {
    const inbox = attention();
    cardsTab.setAttribute('aria-pressed', String(pane === 'cards'));
    attentionTab.setAttribute('aria-pressed', String(pane === 'attention'));
    attentionTab.textContent = inbox.length ? 'Attention (' + inbox.length + ')' : 'Attention';
    if (pane === 'attention') {
      body.replaceChildren(inbox.length ? h('ul.task-list', {}, ...inbox.map((entry) =>
        h('li', {}, button(entry.name, entry.act), h('span.task-meta', {}, entry.reason)))) : h('p.task-empty', {}, 'Nothing needs attention.'));
    } else if (drafting) {
      body.replaceChildren(creationForm());
    } else if (selected) {
      body.replaceChildren(card ? detail(card) : h('p.task-empty', {}, 'Loading task card…'));
    } else {
      body.replaceChildren(h('div.task-actions', {}, button('New card', () => { parentId = undefined; drafting = true; render(); })),
        cards.length ? h('ul.task-list', {}, ...cards.map((item) => h('li', {}, button(item.title, () => open(item.id)),
          h('span.task-meta', {}, item.owner.name + ' · ' + statusText[item.status])))) : h('p.task-empty', {}, 'No task cards on this floor.'));
    }
  }

  function refreshWorkers() {
    workers = [...store.workers.values()];
    const needs = attention().length;
    attentionTab.textContent = needs ? 'Attention (' + needs + ')' : 'Attention';
    if (pane === 'attention') render();
    for (const select of body.querySelectorAll<HTMLSelectElement>('[data-task-owner]')) choices(select, select.dataset.exclude);
  }

  net.onMessage((message) => {
    if (message.t === 'welcome' || message.t === 'floor.enter') {
      cards = [];
      card = undefined;
      selected = undefined;
      drafting = false;
      pending = false;
      refreshWorkers();
      section.hidden = !store.project;
      jump.hidden = section.hidden;
      if (store.project) net.send({ t: 'taskCards.list' });
      render();
    }
    if (message.t !== 'taskCards.list' && message.t !== 'taskCards.open' && message.t !== 'taskCards.error') return;
    if (message.floor !== store.floor) return;
    if (message.t === 'taskCards.error') {
      setPending(false);
      if (selected && !card) { selected = undefined; render(); }
      toast(message.text, 'warn');
    } else if (message.t === 'taskCards.list') {
      cards = message.cards;
      if (card && cards.some((item) => item.id === card?.id && item.revision > card.revision)) net.send({ t: 'taskCards.open', id: card.id });
      if ((!drafting && !selected) || pane === 'attention') render();
      else refreshWorkers();
    } else if (message.saved || message.card.id === selected) {
      setPending(false);
      drafting = false;
      selected = message.card.id;
      card = message.card;
      render();
    }
  });
  store.on('workers', refreshWorkers);
  store.on('floorPlan', refreshWorkers);
  net.onStatus((up) => {
    meeting.disabled = !up;
    setPending(false);
  });
}
