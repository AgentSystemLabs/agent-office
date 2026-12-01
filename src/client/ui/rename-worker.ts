// Giving a worker another name, from the ✏️ on its row in the workers list. The server checks the
// name (unique on the floor, MAX_WORKER_NAME at most) and tells everyone; a refusal comes back as a toast.

import type { WorkerInfo } from '../../shared/protocol';
import type { Net } from '../net';
import { h, openModal } from './dom';

/** Same as MAX_WORKER_NAME on the server (workers/worker.ts). */
const MAX_NAME = 24;

export function renameWorkerDialog(net: Net, w: WorkerInfo) {
  const shell = w.kind === 'shell';
  const current = w.name.replace(/ 🐚$/, '');
  const input = h('input', { type: 'text', maxlength: MAX_NAME, placeholder: current, 'aria-label': 'Name', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  input.value = current;
  const save = h('button.btn.primary', { type: 'submit' }, 'Rename') as HTMLButtonElement;
  const cancel = h('button.btn', { type: 'button' }, 'Cancel');
  const form = h(
    'form.modal',
    { role: 'dialog', 'aria-label': `Rename ${current}` },
    h('header', {}, h('h2', {}, `✏️ Rename ${current}`)),
    h('div.body', {}, h('label', {}, 'New name'), input, h('p.setting-note', {}, `For everyone on this floor. ${shell ? 'It stays a shell (🐚). ' : ''}Its branch and worktree keep the names they have.`)),
    h('footer', {}, cancel, save),
  ) as HTMLFormElement;
  form.noValidate = true;
  const modal = openModal(form, { closeButton: true });
  const sync = () => {
    const name = input.value.trim();
    save.disabled = !name || name === current;
  };
  input.addEventListener('input', sync);
  cancel.addEventListener('click', () => modal.close());
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = input.value.replace(/\s+/g, ' ').trim();
    if (!name || name === current) return;
    net.send({ t: 'worker.rename', workerId: w.id, name });
    modal.close();
  });
  sync();
  setTimeout(() => {
    input.focus();
    input.select();
  }, 30);
}
