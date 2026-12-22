import './office.css';
import { isPermission, type CodexChoice, type HistoryItem, type OfficeCapabilities, type PermissionMode } from '../../../shared/codex-office';
import { isCodexEnvironment, type AgentProvider, type CodexEnvironment } from '../../../shared/providers';
import { store } from '../../state';
import { h } from '../dom';
import { bi, modeName, problem, query } from './api';
import { quotaPanel } from './quota';
import { chooseHistory, sessionTitle } from './history';

const key = (p: CodexEnvironment) => 'agent-office.permission.' + p;
export function preferred(p?: AgentProvider): PermissionMode {
  if (isCodexEnvironment(p)) try {
    const value = localStorage.getItem(key(p));
    if (isPermission(value) && value !== 'full') return value;
  } catch { /* storage disabled */ }
  return 'inherit';
}

const explanation = (p: PermissionMode) => ({
  inherit: bi('使用此供應商在目前工作目錄的原生設定。接續舊會話會重新核對目錄預設。若回報完整存取或權限不符，將停止執行。', 'Use native settings for the current folder. Resuming rechecks the defaults. Inherited full access or a policy mismatch blocks execution.'),
  'read-only': bi('沙箱內只能讀取。寫入、網路或其他受限操作仍須依原生政策審核。', 'Read-only sandbox. Restricted actions remain subject to native review.'),
  workspace: bi('可在工作區寫入。工作區外操作或連網仍可能需要您核准。', 'Allow workspace writes. Other paths and networking may need approval.'),
  'auto-review': bi('使用工作區沙箱。Codex 原生審核器會評估額外要求，可能核准、拒絕或請您確認。', 'Workspace sandbox. The native Codex reviewer may allow, deny or request your input.'),
  full: bi('高風險！員工可能讀寫工作區以外的個人檔案、執行程式及連網。僅在您信任專案及指令時使用。交還或重啟後須重新選擇。', 'High risk. This worker could access personal files outside the workspace, run programs and use the network. Select again after release or restart.'),
})[p];

type Kind = 'hire' | 'queue' | 'settings';
interface Options {
  kind: Kind;
  initial?: PermissionMode;
  worktree?: HTMLInputElement;
  picked?: (row?: HistoryItem) => void;
}

export function nativeOptions(id: string, options: Options) {
  const { kind, worktree } = options;
  const select = h('select', { id: id + '-permission' });
  const note = h('div.native-note');
  const risk = h('input', { type: 'checkbox', id: id + '-risk', autocomplete: 'off' });
  const warning = h('label.native-consent', {}, risk, bi('我了解風險，僅為這名員工開啟完整存取', 'I understand the risk and grant full access to this worker only'));
  const remember = h('input', { type: 'checkbox', id: id + '-remember' });
  const rememberRow = h('label.native-consent', {}, remember, bi('記住此供應商的權限偏好', 'Remember this provider’s permissions'));
  const state = h('div.native-note', { role: 'status' });
  const quota = quotaPanel();
  const retry = h('button.btn.small', { type: 'button' }, bi('重新查詢', 'Retry'));
  const choice = h('select', { id: id + '-session' }, h('option', { value: 'new' }, bi('建立新會話', 'New session')), h('option', { value: 'history' }, bi('接續歷史會話', 'Resume history')));
  const historyBtn = h('button.btn.small', { type: 'button' }, bi('選擇會話', 'Choose session'));
  const historyInfo = h('div.native-note', { translate: 'no' });
  const cwd = h('input', { type: 'text', id: id + '-cwd', autocomplete: 'off', maxlength: 4000, spellcheck: 'false' });
  const folderNote = h('div.native-note');
  const session = h('div.native-source', {},
    h('div.native-row', {}, h('label', { for: choice.id }, bi('會話', 'Session')), choice, historyBtn),
    historyInfo,
    h('div.native-row', {}, h('label', { for: cwd.id }, bi('工作目錄', 'Working folder')), cwd),
    folderNote);
  const element = h('div.native-options', {}, kind === 'hire' ? session : null,
    h('div.native-row', {}, h('label', { for: select.id }, bi('操作權限', 'Permission')), select, retry), state, quota.element, note, warning, rememberRow);
  let provider: CodexEnvironment | undefined;
  let picked: HistoryItem | undefined;
  let available = false;
  let serial = 0;
  let folder = '';
  const mode = () => isPermission(select.value) ? select.value : 'inherit';
  const describe = () => {
    risk.checked = false;
    risk.setCustomValidity('');
    note.textContent = explanation(mode());
    const full = mode() === 'full';
    note.classList.toggle('native-danger', full);
    warning.classList.toggle('hidden', !full);
    rememberRow.classList.toggle('hidden', full);
    if (full) remember.checked = false;
  };
  const sync = () => {
    if (mode() === 'full') describe();
    const history = choice.value === 'history';
    const isolated = !!worktree?.checked;
    choice.disabled = isolated;
    cwd.disabled = isolated;
    historyBtn.classList.toggle('hidden', !history || isolated);
    historyInfo.classList.toggle('hidden', !history || isolated);
    historyInfo.textContent = picked ? sessionTitle(picked) : bi('請選擇原生會話。工作指示留空即可僅匯入，無須傳送訊息。', 'Select a session. Leave the prompt blank to import without sending.');
    cwd.placeholder = isolated ? bi('使用獨立 Git 工作目錄', 'Separate Git worktree') : picked?.cwd ?? folder;
    folderNote.textContent = isolated ? bi('取消獨立工作目錄即可選擇舊會話或指定路徑。', 'Uncheck worktree to resume a session or set a folder.') :
      picked ? bi('留空沿用會話目錄，或輸入現有本機專案的絕對路徑。', 'Leave blank for the session folder or enter an absolute project path.') :
      bi('可指定現有專案的絕對路徑。未指定時使用此樓層專案，資料專用樓層會為員工建立獨立資料夾。', 'Optional existing absolute project path. A data-only floor gives each worker its own folder.');
  };
  const showHistory = () => {
    const p = provider;
    if (!p) return;
    chooseHistory(p, row => {
      if (provider !== p || !element.isConnected) return;
      picked = row;
      cwd.value = '';
      choice.value = 'history';
      choice.setCustomValidity('');
      options.picked?.(row);
      sync();
    });
  };
  historyBtn.onclick = showHistory;
  choice.onchange = () => {
    choice.setCustomValidity('');
    if (choice.value === 'history') showHistory();
    else { picked = undefined; options.picked?.(); }
    sync();
  };
  worktree?.addEventListener('change', () => {
    if (worktree.checked) {
      if (picked) options.picked?.();
      choice.value = 'new'; choice.setCustomValidity(''); picked = undefined; cwd.value = '';
    }
    sync();
  });
  const resetConsent = () => { if (mode() === 'full') describe(); };
  cwd.oninput = resetConsent;
  select.onchange = describe;
  risk.onchange = () => risk.setCustomValidity('');
  const load = async (value: AgentProvider) => {
    const request = ++serial;
    provider = isCodexEnvironment(value) ? value : undefined;
    element.classList.toggle('hidden', !provider);
    quota.reset(provider === 'codex-plus');
    available = false;
    if (!provider) return;
    picked = undefined; choice.value = 'new'; cwd.value = ''; folder = '';
    choice.setCustomValidity('');
    cwd.setCustomValidity('');
    remember.checked = false;
    select.disabled = true;
    select.replaceChildren(h('option', { value: 'inherit' }, modeName('inherit')));
    retry.classList.add('hidden');
    state.textContent = bi('正在核對供應商的原生權限…', 'Checking native permissions…');
    describe();
    sync();
    try {
      const cap = await query<OfficeCapabilities>({ action: 'capabilities', provider, floor: store.floor ?? '' });
      if (request !== serial) return;
      if (!cap.available || cap.provider !== provider) throw new Error(problem());
      folder = cap.defaultDir ?? '';
      const modes = cap.modes.filter(m => isPermission(m) && !(kind === 'queue' && m === 'full'));
      select.replaceChildren(...modes.map(m => h('option', { value: m }, modeName(m))));
      const intended = options.initial ?? preferred(provider);
      // Never preselect full, including when editing an employee who had confirmed it earlier.
      select.value = intended === 'full' ? (modes.includes('read-only') ? 'read-only' : 'inherit') : modes.includes(intended) ? intended : 'inherit';
      remember.checked = kind !== 'settings' && intended !== 'inherit' && intended !== 'full' && intended === select.value;
      state.textContent = (cap.version ? 'Codex ' + cap.version + ' · ' : '') +
        (intended === 'full' ? bi('儲存前請重新選擇權限，完整存取須再次確認。', 'Select the desired mode again before saving. Full access needs fresh confirmation.') :
          !modes.includes(intended) ? bi('上次選項已不可用，請重新選擇。', 'Previous setting unavailable. Select a mode.') :
          bi('僅列出此版本和政策允許的權限', 'Modes allowed by this version and policy'));
      select.disabled = false;
      available = true;
      describe();
      sync();
    } catch (e) {
      if (request !== serial) return;
      retry.classList.remove('hidden');
      state.textContent = (e as Error).message;
    }
  };
  retry.onclick = () => { if (provider) void load(provider); };
  const value = (): CodexChoice | undefined => {
    if (!provider) return undefined;
    const manual = kind === 'hire' && !worktree?.checked;
    return {
      permission: mode(), ...(mode() === 'full' && { confirmFull: risk.checked }),
      ...(manual && choice.value === 'history' && picked && { sessionId: picked.id }),
      ...(manual && cwd.value.trim() && { cwd: cwd.value.trim() }),
    };
  };
  const valid = () => {
    if (!provider) return true;
    if (!available) { state.scrollIntoView({ block: 'center' }); return false; }
    if (kind === 'hire' && !worktree?.checked && choice.value === 'history' && !picked) {
      choice.setCustomValidity(bi('請先選擇一筆未被占用的歷史會話。', 'Choose an available session.'));
      return choice.reportValidity();
    }
    if (mode() === 'full' && !risk.checked) {
      risk.setCustomValidity(bi('請閱讀風險，確認後再繼續。', 'Read and acknowledge the risks to proceed.'));
      return risk.reportValidity();
    }
    return true;
  };
  const safePermission = () => {
    const permission = value()?.permission;
    return permission !== 'full' ? permission : undefined;
  };
  const savePreference = () => {
    if (provider && mode() !== 'full') try {
      if (remember.checked) localStorage.setItem(key(provider), mode());
      else if (kind !== 'settings') localStorage.removeItem(key(provider));
    } catch { /* preference is optional */ }
  };
  return { element, load, value, valid, savePreference, safePermission, resetConsent };
}
