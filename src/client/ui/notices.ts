import { PROFILE_ERROR } from '../../shared/worker-profile';
import { t, zh } from './language';
import { placeLabel } from './work-labels';
import { notifications } from './i18n/notifications';
import { workerMessages } from './i18n/workerMessages';
import { accessMessages } from './i18n/accessMessages';
import { systemMessages } from './i18n/systemMessages';

/**
 * Only use at the server notice/error boundary, never for chat, terminal output, paths or prompts.
 * Literal delimiters only. No regular expression is built from messages, and captured values
 * are substituted once, even when someone's name is "Save" or includes "$&" or "{1}".
 */
const exact = new Map(Object.entries({...notifications, ...workerMessages, ...accessMessages, ...systemMessages,
  [PROFILE_ERROR.invalid]: '員工資料格式有誤，請檢查輸入。',
  [PROFILE_ERROR.name]: '請輸入可辨識的姓名，最多 32 個字。',
  [PROFILE_ERROR.jobTitle]: '職稱最多 48 個字。',
  [PROFILE_ERROR.specialties]: '專長最多 200 個字。',
  [PROFILE_ERROR.responsibilities]: '工作職責最多 1,000 個字。',
  [PROFILE_ERROR.control]: '請移除員工資料中的控制字元。',
  [PROFILE_ERROR.duplicate]: '這個樓層已有同名員工，請換一個姓名。',
  [PROFILE_ERROR.reserved]: '姓名不能與員工 ID 或看板專員的預設名稱相同。',
  [PROFILE_ERROR.stale]: '其他視窗已更新這名員工的資料，請重新開啟後核對。',
  [PROFILE_ERROR.sensitive]: '請移除員工資料中的機密資訊。',
  [PROFILE_ERROR.forbidden]: '只有雇用此員工的帳號或管理員可以編輯資料。',
  [PROFILE_ERROR.shell]: '只有 AI 員工可設定姓名與職務。',
  '{0} was renamed to {1}': '{0} 已改名為 {1}',
  '{0} sent a message to {1}': '{0} 已傳送訊息給 {1}',
  '{0} assigned a task to {1}': '{0} 已指派工作給 {1}',
  'Choose an isolated Codex provider': '請明確選擇官方 Plus 或飛魚，以使用對應的原生登入',
  'Could not prepare the worker safely': '無法安全準備員工環境，請檢查啟動程式和輔助檔案',
  'Invalid model for this provider': '此供應商不支援該模型格式',
  'Could not load models': '無法載入模型清單',
  'Too many requests': '請求過多，請稍後重試',
  'Forbidden': '存取被拒絕',
  'Not authorized': '未取得授權',
  'Permission denied': '權限不足',
  'No such project': '找不到這個專案',
  'Offline': '離線',
  'The office is full': '辦公室已滿',
  '📋 {0} · Task failed · {1}': '📋 {0} · 任務失敗 · {1}',
  '📋 {0} · Task cancelled · {1}': '📋 {0} · 任務已取消 · {1}',
  '{0} hired {1} for issue #{2} across {3}': '{0} 已雇用 {1} 處理議題 #{2}，涵蓋 {3}',
  '{0} hired {1} with a task across {2}': '{0} 已雇用 {1}，並指派跨專案工作（{2}）',
  '{0} hired {1} with a task': '{0} 已雇用 {1} 並指派了工作',
  '{0} hired {1} for issue #{2}': '{0} 已雇用 {1} 處理議題 #{2}',
  '{0} hired {1} across {2}': '{0} 已雇用 {1}，涵蓋 {2}',
  '{0} hired {1}': '{0} 已雇用 {1}',
  '📋 {0} queued issue #{1}': '📋 {0} 已將議題 #{1} 加入佇列',
  '📋 {0} queued a task': '📋 {0} 已將一項任務加入佇列',
  '{0} closed issue #{1} as not planned and took it off the queue': '{0} 已關閉議題 #{1}，標記為不列入計畫並從佇列移除',
  '{0} closed issue #{1} as not planned': '{0} 已關閉議題 #{1} 並標記為不列入計畫',
  '{0} closed issue #{1} and took it off the queue': '{0} 已關閉議題 #{1} 並從佇列移除',
  '{0} closed issue #{1}': '{0} 已關閉議題 #{1}',
}));
const marker = /\{(\d+)\}/g;
const patterns = [...exact.entries()].filter(([source])=>source.includes('{0}') && !source.includes('}{'))
  .map(([source,tw]) => ({ source, tw, pieces: source.split(/\{\d+\}/), weight: source.replace(marker,'').length }))
  .filter(p=>p.weight >= 5 && !['{0} has {1}', '{0} {1} failed'].includes(p.source)).sort((a,b)=>b.weight-a.weight);

function fields(value: string, pieces: string[]): string[] | undefined {
  const last = pieces.at(-1)!;
  if (!value.startsWith(pieces[0]) || !value.endsWith(last)) return;
  const args = [];
  let start = pieces[0].length;
  for (let i=1;i<pieces.length;i++) {
    const end = i === pieces.length-1 ? value.length-last.length : value.indexOf(pieces[i],start);
    if (end < start) return;
    args.push(value.slice(start,end));
    start=end+pieces[i].length;
  }
  return args;
}
function contextual(source: string, args: string[], i: number) {
  const value = args[i] ?? '';
  if (i===0 && (source.startsWith('🤝 The ') || source.startsWith('A {0} meeting seats'))) return t(value);
  if ((source.includes('sat down at') || source.includes('hung a sign')) && i===1 ||
      source.includes('sign down from') && i===2 || i===0 && source.includes("isn't built yet")) return placeLabel(value);
  if (i===2 && (source.includes('coat') || source.startsWith('🐶')) ||
      i===1 && (source.startsWith('📝') || source.includes('asked the') || source.includes('meeting: “'))) return t(value);
  if (i===1 && (source.includes('commented on') || source.includes('labeled'))) return value==='issue'?'議題':value==='PR'?'合併請求':value;
  if (i===0 && (source.startsWith('The ') || source.startsWith('That '))) return placeLabel(exact.get(value) ?? value);
  if (i===1 && source.startsWith('📋 Couldn')) return exact.get(value) ?? value;
  return value;
}

export function notice(value: string) {
  if (!zh() || !value) return value;
  const literal = exact.get(value);
  if (literal) return literal;
  if (value.length > 8192) return value;
  for (const p of patterns) {
    const args = fields(value,p.pieces);
    if (!args) continue;
    return p.tw.replace(marker,(_,i)=>contextual(p.source,args,Number(i)));
  }
  return t(value);
}
