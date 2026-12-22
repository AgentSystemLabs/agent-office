import type { WorkerInfo } from '../../shared/protocol';
import { isCodexEnvironment } from '../../shared/providers';
import { h } from './dom';
import { zh } from './language';

/** A local disclosure only. No access to terminal input, output, or approval decisions. */
export function codexGuide(worker: WorkerInfo) {
  const provider = worker.provider;
  if (worker.kind !== 'agent' || (provider !== 'codex' && !isCodexEnvironment(provider))) return null;
  const chinese = zh();
  const guide = h('details.codex-guide', { translate: 'no' },
    h('summary', {}, chinese ? '登入、/hooks 安全審核與原生權限說明' : 'Sign-in, /hooks review and native permissions'));
  const line = (tw: string, en: string) => guide.append(h('p', {}, chinese ? tw : en));
  if (isCodexEnvironment(provider)) {
    line('員工識別碼：' + worker.id + '。每名員工首次使用時須獨立登入。切換模型請使用 /model。',
      'Worker ID: ' + worker.id + '. Sign in separately for each worker. Use /model to change models.');
    if (provider === 'codex-fly') {
      line('飛魚是第三方服務。請在私人終端機依說明文件設定這名員工的飛魚專用登入，確認服務網址後再交付任務。切勿在共用終端機貼上金鑰，或使用 OpenAI 憑證。',
        'Feiyu is a third party. Follow the setup guide in a private terminal and verify the endpoint. Never paste keys here or use OpenAI credentials for Feiyu.');
    } else line('官方 Plus 請使用 ChatGPT 登入。請勿分享登入連結、驗證碼或密碼。',
      'Use ChatGPT sign-in for Plus. Keep sign-in links, verification codes and passwords private.');
  }
  line('輸入 /hooks，逐項核對 node 執行的 agent-office-codex-hook.cjs 路徑、內容與事件。它會向本機辦公室回報主會話、指示文字、工具名稱、狀態及紀錄位置，供追蹤用量和任務。其他辦公室成員可能看見工作內容。拒絕或未啟用會使追蹤不完整。',
    'Use /hooks to inspect the node command, agent-office-codex-hook.cjs path, contents and events. The local office receives root-session metadata, prompts, tool names, status and transcript location for tracking. Members may see work. Declining limits tracking.');
  line('原生授權：先看命令、工作目錄、讀寫範圍和網路目的地。Allow once 表示僅允許這次，Always allow 會持續授權，Deny 表示拒絕。不確定時請拒絕。選項順序可能不同，本說明不會替您作答。',
    'Review the command, directory, file access and network destination. Prefer a one-time grant when appropriate. Deny if unsure. Option order may vary. This guide never sends a response.');
  return guide;
}
