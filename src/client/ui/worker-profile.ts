import type { WorkerInfo } from '../../shared/protocol';
import { PROFILE_ERROR, PROFILE_FIELDS, PROFILE_LIMITS, readWorkerProfile, workerLabel, workerNameKey, type WorkerProfile } from '../../shared/worker-profile';
import type { Net } from '../net';
import { store } from '../state';
import { h, openModal, toast } from './dom';
import { bi } from './native/api';
import { requestReceipt } from './native/queue-receipt';
import { notice } from './notices';
import './worker-profile.css';

type Field = keyof WorkerProfile;
const labels = {
  name: bi('員工姓名', 'Worker name'),
  jobTitle: bi('職稱', 'Job title'),
  specialties: bi('專長', 'Specialties'),
  responsibilities: bi('工作職責', 'Responsibilities'),
};
const placeholders = {
  name: bi('留空自動命名', 'Leave blank for an automatic name'),
  jobTitle: bi('例如，測試工程師', 'e.g. QA engineer'),
  specialties: bi('例如，日文在地化、介面測試', 'e.g. Japanese localization, UI testing'),
  responsibilities: bi('負責哪些工作？需要交付什麼？', 'What should this worker own and deliver?'),
};

/** The same fields on both hire forms and in the live editor. Never reset a draft on a status update. */
export function profileFields(current?: WorkerInfo) {
  const inputs = {} as Record<Field, HTMLInputElement | HTMLTextAreaElement>;
  const error = h('div.profile-problem', { role: 'alert' });
  const field = (key: Field) => {
    const attrs = { name: key, autocomplete: 'off', translate: 'no', 'aria-label': labels[key],
      placeholder: key === 'name' && current ? bi('請輸入姓名', 'Enter a name') : placeholders[key] };
    const input = inputs[key] = key === 'responsibilities' ? h('textarea', { ...attrs, rows: current ? 4 : 3 }) : h('input', { ...attrs, type: 'text' });
    input.value = current?.[key] ?? '';
    const count = h('small');
    const update = () => {
      const size = Array.from(input.value.trim()).length;
      count.textContent = size + ' / ' + PROFILE_LIMITS[key];
      count.classList.toggle('over', size > PROFILE_LIMITS[key]);
    };
    update();
    input.addEventListener('input', () => {
      error.textContent = '';
      input.removeAttribute('aria-invalid');
      update();
    });
    return h('label', {}, h('span', {}, labels[key], count), input);
  };
  const job = h('div.profile-job', {}, field('specialties'), field('responsibilities'));
  const details = h('details', {}, h('summary', {}, bi('專長與工作職責', 'Specialties and responsibilities')), job);
  const element = h('div.worker-profile', { role: 'group', 'aria-label': bi('姓名與職務', 'Name and role') },
    h('div.profile-main', {}, field('name'), field('jobTitle')), current ? job : details,
    h('p.profile-hint', {}, bi('同樓層的 AI 員工可查閱這些資料，依姓名聯絡與分工。', 'AI workers on this floor can look up these details and delegate by name.')), error);
  const invalid = (message: string, key?: Field) => {
    error.textContent = message;
    if (key) {
      if (key === 'specialties' || key === 'responsibilities') details.open = true;
      inputs[key].setAttribute('aria-invalid', 'true');
      inputs[key].focus();
    }
    return false as const;
  };
  const value = (): WorkerProfile | false | undefined => {
    const raw = Object.fromEntries(PROFILE_FIELDS.map(k => [k, inputs[k].value]));
    for (const key of PROFILE_FIELDS) {
      const result = readWorkerProfile({ [key]: raw[key] }, !!current);
      if (typeof result === 'string') return invalid(notice(result), key);
    }
    const profile = readWorkerProfile(raw, !!current);
    if (typeof profile === 'string') return invalid(notice(profile));
    if (profile.name && profile.name !== current?.name) {
      const key = workerNameKey(profile.name);
      if ([...store.workers.values()].some(w => w.id !== current?.id && workerNameKey(w.name) === key)) {
        return invalid(notice(PROFILE_ERROR.duplicate), 'name');
      }
    }
    return Object.keys(profile).length ? profile : undefined;
  };
  return { element, value, invalid, name: inputs.name };
}

export function profileButton(net: Net, id: string, compact = false) {
  const title = bi('姓名與職務', 'Name and role');
  const button = h('button.btn.edit-profile', { type: 'button', title, 'aria-label': title },
    compact ? h('span', { 'aria-hidden': 'true' }, '✎') : title);
  button.onclick = event => {
    event.stopPropagation();
    const worker = store.workers.get(id);
    if (worker?.kind === 'agent') openProfile(net, worker, button);
  };
  return button;
}

function openProfile(net: Net, current: WorkerInfo, origin: HTMLButtonElement) {
  const fields = profileFields(current);
  const title = bi('姓名與職務', 'Name and role');
  const cancel = h('button.btn', { type: 'button' }, bi('取消', 'Cancel'));
  const submit = h('button.btn.primary', { type: 'submit' }, bi('儲存變更', 'Save changes'));
  const body = h('div.body', {}, h('div.profile-id', {}, h('span.dot', { style: 'background:' + current.color }),
    h('b', { translate: 'no' }, current.name), h('code', {}, 'ID ' + current.id)), fields.element);
  const form = h('form.modal.profile-editor', { role: 'dialog', 'aria-label': title, novalidate: true },
    h('header', {}, h('h2', {}, title)), body,
    h('footer', {}, h('span.grow', {}, bi('儲存不會中斷目前的工作。', 'Work continues while you edit.')), cancel, submit));
  const revision = current.profileRevision ?? 0;
  const off = store.on('workers', () => {
    const live = store.workers.get(current.id);
    if (!live) return modal.close();
    if (!submit.disabled && (live.profileRevision ?? 0) !== revision) fields.invalid(notice(PROFILE_ERROR.stale));
  });
  const modal = openModal(form, { onClose: () => { off(); if (origin.isConnected) origin.focus(); } });
  cancel.onclick = () => modal.close();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const profile = fields.value();
    if (!profile) return;
    if ((store.workers.get(current.id)?.profileRevision ?? 0) !== revision) return fields.invalid(notice(PROFILE_ERROR.stale));
    body.inert = submit.disabled = true;
    form.setAttribute('aria-busy', 'true');
    try {
      const saved = await requestReceipt(net, { t: 'worker.profile', workerId: current.id, revision, profile });
      if (saved) {
        if (profile.name === current.name) toast(bi('已儲存姓名與職務。', 'Name and role saved.'));
        modal.close();
      } else if (saved === undefined) fields.invalid(bi('無法確認是否儲存，請先核對員工清單。', 'Save unconfirmed. Check the worker list before retrying.'));
      else fields.invalid(bi('未儲存，已保留輸入。請查看通知。', 'Changes were not saved. Check the notification. Your draft is here.'));
    } finally {
      body.inert = submit.disabled = false;
      form.removeAttribute('aria-busy');
    }
  };
  fields.name.focus();
  fields.name.select();
}

/** An agent's last message keeps its original sender ID when that colleague is renamed. */
export function lastSender(last: NonNullable<WorkerInfo['lastInput']>) {
  const sender = last.workerId && store.workers.get(last.workerId);
  return sender ? workerLabel(sender) : last.by;
}
