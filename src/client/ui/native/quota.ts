import type { NativeQuota } from '../../../shared/codex-office';
import { h } from '../dom';
import { zh } from '../language';
import { bi, query } from './api';

function period(minutes?: number) {
  if (!minutes) return bi('用量', 'Usage');
  if (minutes === 10080) return bi('每週', 'Weekly');
  if (minutes % 60 === 0) return (minutes / 60) + bi(' 小時', ' h');
  return minutes + bi(' 分鐘', ' min');
}

/** An explicit check against official Plus only. Switching provider cancels the displayed result. */
export function quotaPanel() {
  const button = h('button.btn.small', { type: 'button' }, bi('查詢官方 Plus 額度', 'Check Plus usage'));
  const result = h('div.native-note', { role: 'status', 'aria-live': 'polite' });
  const element = h('div.native-quota.hidden', {}, button, result);
  let serial = 0;
  const reset = (show: boolean) => {
    serial++;
    element.classList.toggle('hidden', !show);
    result.replaceChildren();
    button.disabled = false;
  };
  button.onclick = async () => {
    const n = ++serial;
    button.disabled = true;
    result.textContent = bi('正在向官方 Codex 查詢…', 'Checking with Codex…');
    try {
      const usage = await query<NativeQuota>({ action: 'quota', provider: 'codex-plus' });
      if (n !== serial) return;
      const language = zh() ? 'zh-TW' : 'en';
      const checked = new Date(usage.checked).toLocaleTimeString(language);
      const title = usage.allowed === false ? bi('官方回報目前已受限', 'Usage currently limited') :
        usage.allowed === true ? bi('官方回報一般額度可用', 'Included usage available') :
        bi('官方未確認能否使用', 'Eligibility unknown');
      result.replaceChildren(h('b', {}, title + ' · ' + checked));
      for (const w of usage.windows) {
        const date = w.reset && new Date(w.reset).toLocaleString(language,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
        result.append(h('div', {}, period(w.minutes) + bi('已用 ', ' used ') + w.used + '%' +
          (date ? bi('，預計重設時間 ', ' · expected reset ') + date : '')));
      }
      result.append(h('div', {}, bi('時間依本機顯示。請重新查詢確認是否恢復，未送出的工作不會因此自動重送。',
        'Times are local. Check again to confirm availability. This does not resubmit work.')));
    } catch {
      if (n === serial) result.textContent = bi('暫時查不到額度，請在官方 Codex 核對。', 'Unavailable. Check usage in Codex.');
    } finally { if (n === serial) button.disabled = false; }
  };
  return { element, reset };
}
