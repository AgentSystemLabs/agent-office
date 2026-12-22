import type { ReviewRequest } from '../../../shared/codex-office';
import { store } from '../../state';
import { workerLabel } from '../../../shared/worker-profile';
import { h, openModal, toast } from '../dom';
import { reviewFields } from './review-fields';
import { bi, command, query } from './api';

const instructions = (kind: ReviewRequest['kind']) => ({
  command: bi('執行命令或連線。請核對 command（命令）、cwd（工作目錄）、reason（原因）、網路目的地及額外權限。命令可能讀寫或傳出資料。', 'Check the command, working folder, reason, network destination and extra permissions. Commands can change or transmit data.'),
  file: bi('修改檔案。請確認檔案位置及變更內容。若未提供完整差異或您無法判斷影響，建議拒絕並請員工先說明。', 'Review file paths and changes. Decline and ask for details if the impact is unclear.'),
  permissions: bi('額外權限。請核對 permissions 中的 fileSystem（檔案範圍）和 network（網路）。核准後會在本回合內生效，可能涵蓋多項操作。', 'Check file system and network access. A grant lasts for this turn and can cover several actions.'),
  input: bi('員工需要您的回覆。請核對下方原文，勿填入密碼、金鑰或驗證碼。', 'Check the original question. Do not enter passwords, keys or verification codes.'),
  other: bi('這項外部工具要求須在原生 Codex 自行核對。辦公室僅提供拒絕。', 'Check this external tool in native Codex. Only decline is available here.'),
})[kind];

export async function openReview(worker: string) {
  const title = bi('原生 Codex 安全審核', 'Native Codex review');
  const content = h('div.body', {}, bi('正在核對尚未處理的要求…', 'Checking active requests…'));
  const footer = h('footer');
  const el = h('div.modal.native-review', { role: 'dialog', 'aria-label': title }, h('header', {}, h('h2', {}, title)), content, footer);
  const revision = store.workers.get(worker)?.native?.reviewRevision;
  const count = h('b');
  const refresh = () => {
    const w = store.workers.get(worker);
    if (!w?.native?.pending || w.native.reviewRevision !== revision) return modal.close();
    count.textContent = workerLabel(w) + ' · ' + bi('待處理要求 ', 'Pending requests ') + w.native.pending;
  };
  const off = store.on('workers', refresh);
  const modal = openModal(el, { onClose: off });
  try {
    const { items } = await query<{ items: ReviewRequest[] }>({ action: 'reviews', worker });
    if (!el.isConnected) return;
    const req = items[0];
    if (!req) { content.textContent = bi('目前沒有待處理的要求。', 'No pending requests.'); return; }
    refresh();
    const rows = reviewFields(req);
    content.replaceChildren(
      count,
      h('div', {}, instructions(req.kind)),
      ...(rows.length ? [h('dl.native-facts', {}, ...rows.flatMap(([key,value]) => [
        h('dt', {}, key), h('dd', {}, h('code', { translate:'no', dir:'ltr' }, value))
      ]))] : []),
      h('b', {}, bi('原生要求原文（請逐項核對）', 'Original request — verify before responding')),
      req.original ? h('pre', { dir: 'ltr', translate: 'no' }, req.original) :
        h('p.native-danger', {}, bi('內容過長、含有敏感資訊或無法安全呈現。這裡無法核准，請在原生介面核對。', 'Private, oversized or unsafe content. Approval is unavailable here. Check the native app.')));
    if (req.changes) content.append(h('b', {}, bi('原生檔案變更預覽', 'Native file changes')),
      h('pre', { dir: 'ltr', translate: 'no' }, req.changes));
    if (req.kind === 'file' && !req.allow) content.append(h('p.native-danger', {},
      bi('未取得可核對的完整變更，或這項要求包含額外目錄授權。請拒絕並在原生介面確認。', 'Preview unavailable or broader directory grant requested. Decline and check in Codex.')));
    const fields = new Map<string, HTMLInputElement | HTMLSelectElement>();
    for (const q of req.questions ?? []) {
      const control = q.options.length ? h('select', {}, h('option', { value: '' }, bi('請選擇', 'Choose')),
        ...q.options.map(o => h('option', { value: o.label }, o.label + (o.description ? ' — ' + o.description : '')))) :
        h('input', { type: 'text', autocomplete: 'off', maxlength: 8000 });
      fields.set(q.id, control);
      content.append(h('label', { translate: 'no' }, q.header, ' ', q.question, control));
      if (q.other && control instanceof HTMLSelectElement) {
        const custom = h('input', { type: 'text', autocomplete: 'off', maxlength: 8000, placeholder: bi('或輸入其他回覆', 'Or enter another answer') });
        custom.oninput = () => { if (custom.value) control.value = ''; fields.set(q.id, custom.value ? custom : control); };
        control.onchange = () => { custom.value = ''; fields.set(q.id, control); };
        content.append(custom);
      }
    }
    const error = h('div.native-danger.hidden', { role: 'alert' });
    content.append(error);
    const send = async (decision: 'accept' | 'decline' | 'answer' | 'cancel') => {
      const answers: Record<string, string> = Object.create(null);
      if (decision === 'answer') for (const [id, field] of fields) {
        if (!field.value.trim()) { field.focus(); return; }
        answers[id] = field.value;
      }
      const buttons = [...footer.querySelectorAll('button')];
      buttons.forEach(b => b.disabled = true);
      try {
        if (decision === 'cancel') await command({ action: 'cancel', worker });
        else await command({ action: 'review', worker, key: req.key, decision, ...(decision === 'answer' && { answers }) });
        modal.close();
        toast(bi('已送出這次回覆。', 'Response sent.'));
      } catch (e) {
        error.textContent = (e as Error).message;
        error.classList.remove('hidden');
        buttons.forEach(b => b.disabled = false);
      }
    };
    const input = req.kind === 'input';
    if (req.declineEndsTurn) content.append(h('p.native-note', {}, bi('原生 Codex 只提供取消選項。拒絕時會結束這一回合，未送出的指示會暫停。', 'Codex only offers cancellation for a refusal. The current turn ends and unsent prompts pause.')));
    const deny = h('button.btn', { type: 'button', onclick: () => void send(input ? 'cancel' : 'decline') },
      input ? bi('取消本回合', 'Cancel turn') : req.declineEndsTurn ? bi('拒絕並取消本回合', 'Decline and cancel turn') : bi('拒絕', 'Decline'));
    footer.append(deny, h('span.grow', {}, bi('關閉視窗不會核准', 'Closing never approves')));
    if (req.allow || fields.size) footer.append(h('button.btn', { type: 'button', onclick: () => void send(input ? 'answer' : 'accept') },
      input ? bi('送出回覆', 'Answer') : req.kind === 'permissions' ? bi('本回合允許', 'Allow for this turn') : bi('僅允許這次', 'Allow once')));
    if (!input) deny.focus();
  } catch (e) { content.textContent = (e as Error).message; }
}
