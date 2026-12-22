import { store } from '../../state';
import { h, openModal, toast } from '../dom';
import { confirmDialog } from '../prompt';
import { bi, command, query } from './api';

/** This view never submits. The user must return to the worker to continue. */
export async function openPaused(worker: string) {
  const title = bi('核對未送出指示', 'Check unsent prompts');
  const body = h('div.body', {}, bi('正在讀取…', 'Loading…'));
  const close = h('button.btn', { type: 'button' }, bi('返回員工視窗', 'Return to worker'));
  const el = h('div.modal.native-paused', { role: 'dialog', 'aria-label': title },
    h('header', {}, h('h2', {}, title)), body, h('footer', {}, close));
  const off = store.on('workers', () => {
    const n = store.workers.get(worker)?.native;
    if (!n?.paused || n.phase !== 'connected') modal.close();
  });
  const modal = openModal(el, { onClose: off });
  close.onclick = () => modal.close();
  const refresh = async () => {
    try {
      const { items } = await query<{ items: { key: string; text: string }[] }>({ action: 'paused', worker });
      if (!el.isConnected) return;
      body.replaceChildren(h('p.native-note', {}, bi('下列指示仍保存在本機，會依序送出。關閉此視窗後，須按「接續未完成工作」才會繼續。',
        'These local prompts are paused in order. Close this window and choose Continue pending work to send them.')));
      items.forEach(({key, text}, index) => {
        const label = bi('第 ' + (index + 1) + ' 筆指示', 'Prompt ' + (index + 1));
        const remove = h('button.btn.small', { type: 'button' }, bi('移除這筆', 'Remove'));
        remove.onclick = () => confirmDialog(bi('移除未送出的指示？', 'Remove unsent prompt?'),
          label + bi('將從本機清單移除，無法復原。這不會改變原生會話或其他指示。', ' will be removed permanently. The conversation and other prompts will stay intact.'),
          bi('確認移除', 'Confirm removal'), () => {
            remove.disabled = true;
            void command({ worker, action: 'discard', key, checked: true })
              .then(() => { if (el.isConnected && items.length > 1) void refresh(); else modal.close(); })
              .catch(e => { toast((e as Error).message, 'warn'); modal.close(); });
          });
        body.append(h('div.native-row', {}, h('b', {}, label), h('span.grow'), remove),
          h('pre', { translate:'no', dir:'auto' }, text));
      });
    } catch (err) { body.textContent = (err as Error).message; }
  };
  await refresh();
}
