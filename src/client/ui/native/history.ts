import type { HistoryItem } from '../../../shared/codex-office';
import type { CodexEnvironment } from '../../../shared/providers';
import { h, openModal } from '../dom';
import { zh } from '../language';
import { bi, query } from './api';

export function sessionTitle(row: HistoryItem) {
  return (row.title || bi('未命名會話', 'Untitled session')) + ' · ' + row.id;
}

export const transferHelp = () => bi(
  '先在原視窗完成或取消工作，再關閉該會話並重新整理。占用中的會話無法接手。在辦公室按「交還會話」後，可在同一供應商的 Codex 接續，或開啟 Codex-Tools.cmd，選供應商後選 1，再貼上會話 ID。',
  'Finish or cancel work in the other app, close its session and refresh. Busy sessions cannot be taken over. Release here before resuming with the same Codex profile, or choose your provider and option 1 in Codex-Tools.cmd.');

export function chooseHistory(provider: CodexEnvironment, onPick: (item: HistoryItem) => void) {
  const title = bi('選擇歷史會話', 'Choose a session') + ' · ' + (provider === 'codex-plus' ? bi('官方 Plus', 'Official Plus') : bi('飛魚', 'Feiyu'));
  const filterHint = bi('搜尋已載入的名稱、路徑、模型或會話 ID', 'Search loaded names, paths, models or IDs');
  const filter = h('input', { type: 'search', placeholder: filterHint, 'aria-label': filterHint, autocomplete: 'off' });
  const refresh = h('button.btn.small', { type: 'button' }, bi('重新整理', 'Refresh'));
  const list = h('div.native-sessions');
  const status = h('div.native-note', { role: 'status' });
  const more = h('button.btn', { type: 'button' }, bi('載入更多', 'Load more'));
  const cancel = h('button.btn', { type: 'button' }, bi('取消', 'Cancel'));
  const el = h('div.modal.native-history', { role: 'dialog', 'aria-label': title },
    h('header', {}, h('h2', {}, title)),
    h('div.body', {}, h('p.native-note', {}, transferHelp()), h('div.native-row', {}, filter, refresh), status, list),
    h('footer', {}, more, h('span.grow'), cancel));
  const modal = openModal(el);
  const rows = new Map<string, HistoryItem>();
  let cursor: string | undefined;
  let busy = false;
  const render = () => {
    const needle = filter.value.toLowerCase().trim();
    const items = [...rows.values()].filter(r => [r.title, r.id, r.cwd, r.model].some(v => v?.toLowerCase().includes(needle)));
    const labels: Record<string, string> = { cli: bi('終端機', 'Terminal'), vscode: 'VS Code', exec: 'Codex exec', appServer: 'Codex' };
    list.replaceChildren(...items.map(row => {
      const info = [row.updated ? new Date(row.updated * 1000).toLocaleString(zh() ? 'zh-TW' : 'en') : '', row.source && labels[row.source], row.model].filter(Boolean).join(' · ');
      const btn = h('button.native-session', { type: 'button', disabled: row.occupied },
        h('b', { translate: 'no' }, row.title || bi('未命名會話', 'Untitled session')),
        h('span.native-state', {}, row.occupied ? bi('使用中', 'In use') : bi('選擇', 'Select')),
        h('small', {}, info), h('code', { translate: 'no' }, row.cwd), h('small', { translate: 'no' }, row.id));
      btn.addEventListener('click', () => { modal.close(); onPick(row); });
      return btn;
    }));
    status.textContent = busy ? bi('正在查詢原生會話…', 'Loading native sessions…') : items.length ?
      (zh() ? '已顯示 ' + items.length + ' 筆，共載入 ' + rows.size + ' 筆。僅列出未封存的主會話。' :
        'Showing ' + items.length + ' of ' + rows.size + ' loaded. Unarchived main sessions only.') : bi('目前沒有符合的會話。', 'No matching sessions.');
    refresh.disabled = more.disabled = busy;
    more.classList.toggle('hidden', !cursor);
  };
  const load = async (reset: boolean) => {
    if (busy) return;
    busy = true;
    if (reset) { rows.clear(); cursor = undefined; }
    render();
    try {
      const page = await query<{ items: HistoryItem[]; next?: string }>({ action: 'history', provider, ...(cursor ? { cursor } : {}) });
      if (!el.isConnected) return;
      for (const item of page.items) rows.set(item.id, item);
      cursor = page.next && cursor !== page.next ? page.next : undefined;
      busy = false;
      render();
    } catch (e) {
      busy = false;
      render();
      status.textContent = (e as Error).message;
    }
  };
  cancel.onclick = () => modal.close();
  filter.oninput = render;
  refresh.onclick = () => void load(true);
  more.onclick = () => void load(false);
  filter.focus();
  void load(true);
}
