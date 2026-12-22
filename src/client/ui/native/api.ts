import type { EffectivePermission, NativeInfo, OfficeCommand, PermissionMode } from '../../../shared/codex-office';
import { zh } from '../language';

export const bi = (tw: string, en: string) => zh() ? tw : en;

const problems: Record<string, [string, string]> = {
  admin: ['請使用本機管理員帳號登入。', 'Sign in as a local administrator.'],
  origin: ['請從本機辦公室頁面操作。', 'Open this action from the local office.'],
  disabled: ['此辦公室未啟用原生 Codex。', 'Native Codex is disabled.'],
  profile: ['供應商或設定目錄不符，已停止連線以保護會話。', 'Provider or home mismatch. Connection stopped.'],
  connection: ['無法連上這個供應商。請先開啟對應的 Codex 並登入，或用程式目錄的 Codex-Tools.cmd 選 2 啟動本機服務，再重新連接。', 'Start and sign in to the matching Codex app, or use option 2 in Codex-Tools.cmd to start its local service, then reconnect.'],
  session: ['會話編號無效，請從清單重選。', 'Invalid thread. Choose a session from the list.'],
  missing: ['找不到這名員工或原生會話。請重新整理並核對供應商及封存狀態。', 'Worker or thread not found. Refresh and check its provider and archive status.'],
  occupied: ['此會話仍在使用中。請先完成或取消原本的工作，關閉使用該會話的視窗，等候釋放後重新連接。原生終端機退出後可能仍要等約一分鐘。', 'Session in use. Finish or cancel its work and close the other session before reconnecting. Release can take about a minute after closing the CLI.'],
  unsafe: ['原生設定會啟用完整存取或外部沙箱，已停止工作。請明確選擇受支援的權限。', 'Unsafe inherited policy. Choose a supported permission explicitly.'],
  unsupported: ['目前版本或組織政策不支援此權限。請改選可用項目。', 'This mode is unavailable under the current version or policy.'],
  permission: ['權限與原生回報不符，或尚未確認完整存取。請核對設定。', 'Permission mismatch or missing full access confirmation.'],
  sensitive: ['內容可能含有機密資訊，已停止傳送。請移除機密後重試。', 'Remove sensitive information before sending.'],
  review: ['無法安全處理這項要求。請取消本回合並到原生 Codex 核對。', 'This request requires the native Codex interface. Cancel this turn first.'],
  expired: ['這項要求已結束或已回覆，請查看最新狀態。', 'Request expired or already answered.'],
  storage: ['無法儲存進度，指示尚未送出。請檢查磁碟空間及資料夾寫入權限。', 'Progress could not be saved. Nothing was sent. Check disk space and folder permissions.'],
  prompt: ['請輸入 1 至 20,000 個字元的工作指示。', 'Enter a prompt of up to 20,000 characters.'],
  busy: ['員工正在工作或套用設定，請稍候。', 'Wait for the current turn or settings change to finish.'],
  idle: ['目前沒有可執行這項操作的工作。', 'No applicable turn.'],
  closed: ['原生會話已關閉。請重新連接。', 'Native session closed. Reconnect.'],
  encrypted: ['供應商無法驗證加密內容。原會話已保留，請使用同一供應商重試，或另開新會話接續。', 'Encrypted content rejected. The original is intact. Retry on the same provider or start a new session.'],
  limit: ['供應商額度已用完或受到速率限制。請等額度恢復後重試。', 'Provider usage or rate limit reached. Retry when available.'],
  login: ['請在對應的 Codex 完成登入，再重新連接。請勿在辦公室輸入金鑰。', 'Sign in using the matching Codex app. Do not enter keys here.'],
  model: ['模型無法使用或與原生回報不符。請重新整理模型清單並核對 ID。', 'Model unavailable or mismatched. Refresh and check its ID.'],
  effort: ['此模型未回報支援所選推理強度。請使用預設值或重新選擇。', 'Select a reported reasoning level or use the default.'],
  cwd: ['請選擇存在的本機專案絕對路徑。不能使用磁碟根目錄、個人目錄本身、認證或辦公室資料目錄。', 'Choose an existing absolute local project folder outside protected locations.'],
  uncertain: ['無法確認上次指示是否送達。請先核對原生歷史，辦公室不會自動重送。', 'Delivery unconfirmed. Check native history first. Office will not resend.'],
  native: ['原生 Codex 拒絕了這項操作。請核對這個供應商的登入、模型、設定和會話狀態。', 'Codex declined the operation. Check the provider login, model, settings and session.'],
  timeout: ['原生 Codex 回應逾時。請先核對會話進度，以免重複執行。', 'Codex timed out. Check progress before retrying.'],
  turn: ['原生回合失敗。請核對模型、額度及連線，再送出工作。', 'Turn failed. Check the model, usage limits and connection.'],
  protocol: ['原生服務回報無法辨識的資料，已停止這項操作。', 'Unexpected response from the native service.'],
};
export function problem(code = 'connection') {
  return bi(...(Object.hasOwn(problems, code) ? problems[code] : problems.protocol));
}
const modes: Record<PermissionMode, [string, string]> = {
  inherit: ['沿用原生 Codex 設定', 'Inherit Codex settings'],
  'read-only': ['唯讀', 'Read only'],
  workspace: ['工作區自主操作', 'Workspace write'],
  'auto-review': ['工作區自主操作與自動審核', 'Workspace with auto review'],
  full: ['完整存取（高風險）', 'Full access (high risk)'],
};
export const modeName = (mode: PermissionMode) => bi(...modes[mode]);

export function effectiveLabel(p?: EffectivePermission) {
  if (!p) return bi('尚無原生權限回報', 'No effective policy reported');
  const box = { readOnly: modeName('read-only'), workspaceWrite: modeName('workspace'), dangerFullAccess: modeName('full'), externalSandbox: bi('外部沙箱', 'External sandbox') }[p.sandbox];
  const policy: Record<string, string> = { 'on-request': '按需求審核', never: '不要求核准', 'on-failure': '失敗時審核', untrusted: '審核不受信任的操作', granular: '自訂審核' };
  const approver = p.reviewer === 'user' ? bi('由您審核', 'User review') : ['auto_review', 'guardian_subagent'].includes(p.reviewer) ? bi('自動審核', 'Auto review') : p.reviewer;
  return [box, zh() && Object.hasOwn(policy, p.approval) ? policy[p.approval] : p.approval, approver].join(' · ');
}

export function phaseLabel(n: NativeInfo) {
  return n.phase === 'connected' ? effectiveLabel(n.effective) : n.phase === 'released' ? (n.draft ? bi('已中斷連線','Disconnected') : bi('已交還會話', 'Session released'))
    : n.phase === 'connecting' ? bi('連線中', 'Connecting') : bi('尚未連接', 'Disconnected');
}
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try { res = await fetch('/api/codex-office' + path, { credentials: 'same-origin', cache: 'no-store', ...init }); }
  catch { throw new Error(problem()); }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(problem(data?.error ?? (res.status === 403 || res.status === 401 ? 'admin' : 'protocol')));
  return data as T;
}
export function query<T>(params: Record<string, string>) { return request<T>('?' + new URLSearchParams(params)); }
export function command(body: OfficeCommand) {
  return request<{ ok: true }>('', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
