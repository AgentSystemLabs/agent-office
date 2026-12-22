import { workerLabel } from '../../../shared/worker-profile';
import { profileButton } from '../worker-profile';
import type { WorkerInfo } from '../../../shared/protocol';
import { isCodexEnvironment } from '../../../shared/providers';
import { canReplaceDetached, type NativeInfo } from '../../../shared/codex-office';
import { isBusy } from '../../../shared/status';
import type { Net } from '../../net';
import { store } from '../../state';
import { h, openModal, toast } from '../dom';
import { confirmDialog } from '../prompt';
import { agentFields } from '../provider';
import { bi, command, modeName, phaseLabel, problem } from './api';
import { transferHelp } from './history';
import { nativeOptions } from './options';
import { openReview } from './review';
import { quotaPanel } from './quota';
import { promptCheck } from './prompt-check';
import { openPaused } from './paused';

function settings(w: WorkerInfo) {
  if (!w.native || !isCodexEnvironment(w.provider) || !store.project) return;
  const id = 'native-worker-' + w.id;
  const title = bi('員工設定', 'Worker settings') + ' · ' + workerLabel(w);
  const connected = w.native.phase === 'connected';
  const model = agentFields({ ...store.project, agentProviders: [w.provider], defaultProvider: w.provider }, id,
    { provider: w.provider, model: w.model, effort: w.effort });
  const provider = model.element.querySelector('select')!;
  provider.disabled = true;
  const extra = nativeOptions(id, { kind: 'settings', initial: w.native.permission });
  void extra.load(w.provider);
  const folder = !connected && !w.worktree ? h('input', { id: id + '-folder', type: 'text', autocomplete: 'off', spellcheck: 'false',
    maxlength: 4000, placeholder: w.native.cwd ?? bi('沿用會話或預設目錄', 'Keep session or default folder') }) : undefined;
  folder?.addEventListener('input', extra.resetConsent);
  model.element.addEventListener('input', extra.resetConsent);
  const status = h('div.native-note', { role: 'status' });
  const save = h('button.btn.primary', { type: 'submit' }, connected ? bi('套用並核對', 'Apply and verify') : bi('套用並重新連接', 'Apply and reconnect'));
  const cancel = h('button.btn', { type: 'button' }, bi('取消', 'Cancel'));
  const form = h('form.modal.native-settings', { role: 'dialog', 'aria-label': title },
    h('header', {}, h('h2', {}, title)), h('div.body', {},
      h('div.native-note', {}, bi('實際狀態　', 'Effective state  ') + phaseLabel(w.native)),
      model.element, extra.element,
      folder ? h('div.native-row', {}, h('label', { for: folder.id }, bi('變更工作目錄', 'Change folder')), folder) : null,
      folder ? h('div.native-note', {}, bi('留空不變更。請輸入已存在的本機專案絕對路徑。變更目錄後會重新核對原生權限。', 'Leave empty to keep the folder. Use an existing absolute project path. Codex will verify the policy again.')) : null,
      h('div.native-note', {}, bi('清空模型欄會沿用目前會話的模型。清單中的 ✓ 代表此供應商在辦公室本次啟動後曾成功回覆。', 'An empty model keeps the current session model. A check marks a successful reply on this provider during this office run.')),
      status), h('footer', {}, cancel, save));
  const modal = openModal(form, { onClose: store.on('workers', () => {
    const live = store.workers.get(w.id);
    if (!live) return modal.close();
    const heading = bi('員工設定', 'Worker settings') + ' · ' + workerLabel(live);
    form.querySelector('h2')!.textContent = heading;
    form.setAttribute('aria-label', heading);
  }) });
  cancel.onclick = () => modal.close();
  form.noValidate = true;
  form.onsubmit = async e => {
    e.preventDefault();
    if (save.disabled || !model.valid() || !extra.valid()) return;
    const choice = extra.value();
    if (!choice) return;
    save.disabled = true;
    status.textContent = bi('正在向原生 Codex 核對設定…', 'Checking with Codex…');
    try {
      await command({ action: connected ? 'settings' : 'connect', worker: w.id, ...(folder?.value.trim() && { cwd: folder.value.trim() }), model: model.model(), effort: model.effort(), permission: choice.permission, confirmFull: choice.confirmFull });
      extra.savePreference();
      modal.close();
      toast(connected ? bi('已核對原生員工設定。', 'Native settings verified.') : bi('正在重新連接，請查看員工狀態。', 'Reconnecting. Check the worker status.'));
    } catch (err) {
      status.classList.add('native-danger');
      status.textContent = (err as Error).message;
      save.disabled = false;
    }
  };
}

function hookLabel(n: NativeInfo) {
  const hooks = n.hooks;
  if (!hooks) return bi('尚未取得 Hooks 狀態。', 'Hook status unavailable.');
  const origins: Record<string, string> = {
    system: '系統', user: '個人', project: '專案', mdm: '裝置管理', sessionFlags: '會話參數', plugin: '外掛',
    cloudRequirements: '雲端政策', cloudManagedConfig: '雲端管理', legacyManagedConfigFile: '舊版設定檔', legacyManagedConfigMdm: '舊版裝置管理', unknown: '其他',
  };
  const sources = Object.entries(hooks.sources ?? {}).map(([id,n]) => bi(origins[id] ?? '其他', id) + ' ' + n).join(' · ');
  return bi('原生 Hooks 共 ' + hooks.total + ' 項，停用 ' + hooks.disabled + ' 項，待審核 ' + hooks.review + ' 項。',
       'Native hooks ' + hooks.total + ' · disabled ' + hooks.disabled + ' · pending review ' + hooks.review + '.') + (sources ? ' ' + bi('來源　', 'Sources  ') + sources + '。' : '') +
       (hooks.modified ? bi('有 ' + hooks.modified + ' 項內容已變更，請重新查核。', 'Changed hooks require another review.') : '');
}

function details(w: WorkerInfo) {
  const n = w.native!;
  const p = n.effective;
  const row = (label: string, value?: string) => value ? h('p', {}, h('b', {}, label + '　'), h('span', { translate: 'no' }, value)) : null;
  const roots = p?.writableRoots?.join(' · ');
  const net = p?.network === true ? bi('允許', 'Allowed') : p?.network === false ? bi('受限', 'Restricted') : bi('未回報', 'Unknown');
  return h('div.native-details', {},
    row(bi('員工姓名', 'Worker name'), w.name), row(bi('職稱', 'Job title'), w.jobTitle),
    row(bi('專長', 'Specialties'), w.specialties), row(bi('工作職責', 'Responsibilities'), w.responsibilities),
    row(bi('設定', 'Mode'), modeName(n.permission)),
    p ? row(bi('原生回報', 'Native policy'), [p.sandbox, p.approval, p.reviewer, p.profile].filter(Boolean).join(' · ')) : null,
    p ? row(bi('網路', 'Network'), net) : null,
    row(bi('工作目錄', 'Folder'), n.cwd), row(bi('原生回報可寫入範圍', 'Reported writable roots'), roots),
    row(bi('會話 ID', 'Thread ID'), n.draft ? bi('尚無對話，首次送出後才會建立歷史', 'History starts with the first turn') : w.sessionId), row(bi('員工 ID', 'Worker ID'), w.id),
    row(bi('前一筆會話 ID', 'Previous thread ID'), n.previousSession),
    row(bi('最近的工作指示', 'Last instruction'), w.prompt),
    h('p', {}, hookLabel(n) + ' ' + bi('辦公室使用原生回合事件追蹤進度，不會安裝或信任 Hooks。若您需要啟用某項 Hook，請在對應的 Codex 以 /hooks 核對來源、命令、內容和傳送目的地。無法確認時請保持停用。',
      'Native turn events track progress. Office does not install or trust hooks. Inspect the source, command, contents and destination in /hooks. Leave uncertain hooks disabled.')),
    h('p', {}, bi('原生授權提示中，Allow once 表示僅允許這次，Always allow 可能持續授權，Deny 代表拒絕。請先核對原文、檔案範圍及網路目的地。無法判斷時請拒絕。', 'Check the original command, files and destination before granting access. Decline if unsure.')),
    h('p', {}, transferHelp()),
    h('p', {}, bi('使用此供應商既有的原生登入。請在對應的 Codex 登入，勿在辦公室輸入金鑰或驗證碼。', 'Uses the matching native login. Never enter keys or codes here.')));
}

/** A native thread accepts structured prompts only. Keystrokes in the viewer never reply to approvals. */
export function nativeConsole(net: Net, id: string) {
  const body = h('div.native-details');
  const detailsView = h('details', {}, h('summary', {}, bi('會話、工作目錄與 Hooks 安全說明', 'Session, folder and hook safety')), body);
  const state = h('span.native-note');
  const error = h('div.native-danger', { role: 'alert' });
  const quota = quotaPanel();
  let showQuota = false;
  const extra = h('div.native-note');
  const input = h('textarea', { rows: 2, autocomplete: 'off', 'aria-label': bi('工作指示', 'Prompt'),
    placeholder: bi('輸入工作指示，按 Ctrl + Enter 送出', 'Enter a prompt. Ctrl + Enter to send') });
  const send = h('button.btn.primary', { type: 'submit' }, bi('送出', 'Send'));
  const chat = h('form.native-chat', {}, input, send);
  const fetchWorker = () => store.workers.get(id);
  const exec = async (action: 'cancel' | 'connect' | 'continue' | 'release' | 'acknowledge') => {
    try { await command({ worker: id, action }); }
    catch (e) { toast((e as Error).message, 'warn'); }
  };
  const button = (label: string, onclick: () => void) => h('button.btn', { type: 'button', onclick }, label);
  const setup = button(bi('員工設定', 'Worker settings'), () => { const w = fetchWorker(); if (w) settings(w); });
  const cancel = button(bi('取消本回合', 'Cancel turn'), () => void exec('cancel'));
  const resume = button(bi('重新連接', 'Reconnect'), () => void exec('connect'));
  const carry = button(bi('接續未完成工作', 'Continue pending work'), () => void exec('continue'));
  const preview = button(bi('核對未送出指示', 'Check unsent prompts'), () => void openPaused(id));
  const acknowledge = button(bi('已核對送達狀態', 'Delivery checked'), () =>
    confirmDialog(bi('已核對原生會話？', 'Checked native history?'),
      bi('不會重送上次指示或自動執行後續工作。核對進度後，您可以取回上次指示，或檢查暫停中的指示。', 'This clears the pause without resending. Check progress and decide whether to edit the last instruction.'),
      bi('解除暫停', 'Clear pause'), () => void exec('acknowledge')));
  const recall = button(bi('取回上次指示', 'Edit last prompt'), () => {
    const prompt = fetchWorker()?.prompt;
    if (!prompt || input.disabled) return;
    if (input.value) return toast(bi('輸入框已有內容，請先保留或清空。', 'Save or clear the existing draft first.'), 'warn');
    input.value = prompt;
    input.focus();
  });
  const review = button(bi('查看要求', 'Review request'), () => void openReview(id));
  review.classList.add('primary');
  const release = button(bi('交還會話', 'Release session'), () => {
    const draft = fetchWorker()?.native?.draft;
    if (draft) {
      confirmDialog(bi('暫時中斷連線？', 'Disconnect this draft?'),
        bi('尚未開始對話，沒有可轉移的歷史。會保留員工與未送出的指示。您可以在「員工設定」變更工作目錄後重新連接。',
          'This draft has no history yet. The worker and unsent prompts stay here. Set a different working folder in Worker settings before reconnecting.'),
        bi('暫時中斷連線', 'Disconnect draft'), () => void exec('release'));
    } else confirmDialog(bi('交還會話？', 'Release session?'), bi('員工會保留在辦公室，原生會話會釋放供其他應用程式接續。其他程式可能記住先前的權限，接手後請先核對。下次需手動重新連接。', 'The worker stays here. Other apps can resume after release and may remember earlier access. Check their permissions. Reconnect manually later.'),
      bi('交還會話', 'Release session'), () => void exec('release'));
  });
  const copySession = button(bi('複製會話 ID', 'Copy session ID'), () => {
    const worker = fetchWorker();
    if (!worker?.sessionId || worker.native?.draft) return;
    void Promise.resolve().then(() => navigator.clipboard.writeText(worker.sessionId!)).then(
      () => toast(bi('已複製會話 ID，請勿分享給他人。', 'Session ID copied. Keep it private.')),
      () => { detailsView.open = true; toast(bi('請從下方會話資訊手動複製 ID。', 'Copy the ID from the session details.'), 'warn'); });
  });
  const fresh = button(bi('保留歷史並另開會話', 'Keep history and start fresh'), () => {
    const previous = fetchWorker()?.sessionId;
    if (!previous) return;
    confirmDialog(bi('已核對原生會話和工作進度？', 'Have you checked the original session and progress?'),
      bi('會使用同一供應商及唯讀權限開啟空白會話，保留舊會話與工作目錄。舊內容不會帶入，指示不會自動送出。請先核對已做過的操作，再手動補充背景和指示。', 'Start an empty read-only session with the same provider and folder. The old thread stays intact. No messages are copied or automatically sent. Check completed work first.'),
      bi('已核對，另開唯讀會話', 'Checked. Start read-only'), () => {
        void command({worker:id,action:'start-fresh',previous,checked:true}).catch(e => toast((e as Error).message,'warn'));
      });
  });
  const dismiss = button(bi('解雇', 'Dismiss'), () => {
    const w = fetchWorker();
    if (!w) return;
    confirmDialog(bi('解雇員工', 'Dismiss worker') + ' · ' + w.name,
      bi('會中止當前工作、移除員工和未送出的工作指示，保留原生歷史會話、專案檔案及 Git 分支。', 'Stops this worker and removes unsent prompts. Native session history, files and Git branches are kept.'),
      bi('解雇並保留歷史', 'Dismiss and keep history'), () => net.send({ t: 'worker.kill', workerId: id, cleanup: 'keep' }));
  });
  const top = h('div.native-console', {}, h('div.native-tools', {}, state, review, profileButton(net, id), setup, acknowledge, preview, carry, recall, cancel, resume, release, copySession, fresh, dismiss), error, quota.element, extra, detailsView);
  const show = (el: HTMLElement, yes: boolean) => el.classList.toggle('hidden', !yes);
  let sending = false;
  const update = (w: WorkerInfo) => {
    const n = w.native;
    if (!n) return;
    const connected = n.phase === 'connected';
    const busy = isBusy(w.status);
    const ready = connected && !n.changing;
    const name = workerLabel(w);
    input.placeholder = bi('傳送工作指示給 ' + name + '，按 Ctrl + Enter 送出', 'Prompt ' + name + '. Ctrl + Enter to send');
    chat.setAttribute('aria-label', bi('與 ' + name + ' 對話', 'Chat with ' + name));
    state.textContent = phaseLabel(n) + (n.confirmed ? bi(' · 已有成功回覆', ' · Reply observed') : '');
    show(review, !!n.pending && connected);
    show(cancel, ready && (w.status === 'working' || w.status === 'needs_input'));
    show(resume, !connected && n.phase !== 'connecting');
    release.textContent = n.draft ? bi('暫時中斷連線', 'Disconnect draft') : bi('交還會話', 'Release session');
    show(release, ready && !busy);
    show(copySession, n.phase === 'released' && !!w.sessionId);
    show(fresh, !busy && !n.changing && !w.meeting && !!w.sessionId && !n.draft && (canReplaceDetached(n) ||
      (ready && w.status === 'failed' && n.problem === 'encrypted')));
    acknowledge.textContent = n.uncertain ? bi('已核對送達狀態', 'Delivery checked') : bi('結束中斷的工作', 'End interrupted task');
    show(acknowledge, ready && !busy && !!(n.uncertain || n.interrupted));
    show(preview, ready && !busy && !!n.paused && !!n.queued);
    show(carry, ready && !busy && !n.uncertain && !!(n.interrupted || n.queued));
    show(recall, ready && !busy && !n.interrupted && !n.paused && !!w.prompt);
    setup.disabled = busy || !!n.changing || n.phase === 'connecting';
    dismiss.disabled = !!n.changing;
    show(error, !!n.problem);
    const quotaVisible = n.problem === 'limit' && w.provider === 'codex-plus';
    if (quotaVisible !== showQuota) quota.reset(showQuota = quotaVisible);
    error.textContent = n.problem ? problem(n.problem) : '';
    extra.textContent = n.phase === 'released' ? (w.sessionId ? transferHelp() : bi('空白會話已中斷。可在「員工設定」調整目錄，或直接重新連接。','Draft disconnected. Change the folder in Worker settings or reconnect.')) : n.pending ? bi('請開啟「查看要求」核對原文並作答。', 'Open the request to review and respond.') :
      n.uncertain ? problem('uncertain') :
      n.interrupted ? bi('上次工作中斷。已保留進度，請核對後再接續。', 'Work interrupted. Check progress before continuing.') :
      n.paused ? bi('尚有 ' + (n.queued ?? 0) + ' 筆指示未送出。請先核對上一回合，再按「接續未完成工作」。', (n.queued ?? 0) + ' unsent prompts. Check the last turn before continuing.') :
      n.queued ? bi('待送出的指示 ' + n.queued + ' 筆', n.queued + ' prompts queued') : '';
    show(extra, !!extra.textContent);
    if (detailsView.open) body.replaceChildren(details(w));
    send.disabled = input.disabled = sending || !ready || !!n.pending || !!n.interrupted || !!n.paused || (n.queued ?? 0) >= 20;
    show(chat, connected);
  };
  detailsView.ontoggle = () => { const w = fetchWorker(); if (detailsView.open && w) body.replaceChildren(details(w)); };
  const submit = async () => {
    if (send.disabled || sending || !promptCheck(input, input.value)) return;
    const text = input.value;
    sending = send.disabled = input.disabled = true;
    try {
      await command({ action: 'prompt', worker: id, text });
      if (input.value === text) input.value = '';
    } catch (e) { toast((e as Error).message, 'warn'); }
    finally {
      sending = false;
      const w = fetchWorker();
      if (w) update(w);
      if (input.isConnected && !input.disabled) input.focus();
    }
  };
  input.onkeydown = e => {
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submit(); }
  };
  chat.noValidate = true;
  chat.onsubmit = e => { e.preventDefault(); submit(); };
  return { top, chat, update, focus: () => input.focus(), insert: (paths: string) => {
    if (input.disabled) return;
    input.setRangeText(paths, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
  } };
}
