'use strict';
// Interactive only. A UUID, never arbitrary command-line text, is handed to the local native TUI.
const path = require('node:path');
const { createInterface } = require('node:readline/promises');
const { pathToFileURL } = require('node:url');
const { prepare, localEnvironment, workspace } = require('./local-office.cjs');
const code = path.resolve(__dirname, '..');
const english = process.argv[2] === 'en';
const t = (zh, en) => english ? en : zh;
prepare(process.env, localEnvironment(workspace(code), english));

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error(t('請在本機互動式終端機開啟 Codex-Tools.cmd。', 'Run Codex-Tools.cmd in a local interactive terminal.'));
    process.exitCode = 1;
    return;
  }
  const tools = await import(pathToFileURL(path.join(code, 'dist/server/server/native/transfer.js')).href);
  const rl = createInterface({ input:process.stdin, output:process.stdout });
  const ask = async (zh,en) => (await rl.question(t(zh,en)+' ')).trim();
  try {
    console.log(t('Agent Office ｜本機 Codex 工具', 'Agent Office | Local Codex tools'));
    console.log(t('您隨時可以按 Enter 取消。請勿在這裡輸入金鑰、密碼或驗證碼。','Enter cancels. Never enter keys, passwords or verification codes here.'));
    const p = await ask('供應商　1 官方 Plus　2 飛魚　►', 'Provider  1 Official Plus  2 Feiyu  >');
    if (!['1','2'].includes(p)) return;
    const provider = p === '1' ? 'codex-plus' : 'codex-fly';
    const action = await ask('操作　1 接續已交還的會話　2 啟動這個供應商的本機服務　►',
      'Action  1 Resume a released session  2 Start this local service  >');
    if (action === '1') {
      console.log(t('先關閉其他使用該會話的視窗。在辦公室按「交還會話」後，複製該員工的會話 ID。',
        'Close other clients for this thread. Release it in Office and copy its session ID.'));
      console.log(t('工具會先將這筆會話設為唯讀、按需求審核、由您審核，不更改全域設定。開啟後請再次核對。不要核准不確定的命令或 Hooks。',
        'This sets the session to read-only, on-request, user review. No global changes. Verify it in Codex. Decline unfamiliar commands or hooks.'));
      console.log(t('輸入 /exit 可離開原生終端機。等候釋放後，在辦公室按「重新連接」。',
        'Use /exit to leave Codex. Wait for release and choose Reconnect in Office.'));
      const id = await ask('會話 ID（僅限 UUID）　►','Session ID (UUID only)  >');
      if (!id) return;
      rl.close();
      const released = await tools.resumeTerminal(provider,id.toLowerCase(), () => console.log(
        t('正在等候原生 Codex 釋放會話，通常約一分鐘。此視窗會自動關閉。','Waiting for Codex to release the session. This usually takes a minute. This window will close automatically.')));
      if (!released) {
        console.error(t('原生服務仍保留此會話，請先檢查其他視窗並稍後重試。', 'Still in use. Check other windows and try again later.'));
        process.exitCode = 1;
      } else console.log(t('原生會話已釋放，可以回辦公室重新連接。', 'Session released. Reconnect in Office.'));
    } else if (action === '2') {
      console.log(t('僅嘗試啟動已安裝的本機服務。它會使用指定供應商的既有設定及登入，可能一直在背景執行。',
        'Start the installed service with the existing native settings and login. It may keep running in the background.'));
      console.log(t('不會重新啟動、更新、啟用遠端控制或代為授權。', 'No restart, update, remote control or approvals.'));
      const confirm = await ask('輸入 1 確認啟動，或直接按 Enter 取消　►','Type 1 to start, or Enter to cancel  >');
      if (confirm !== '1') return;
      const result = await tools.startLocalProvider(provider);
      console.log(result === 'running' ? t('已連上原本的本機服務，無須重新啟動。','Service is already running.') :
        t('本機服務已啟動並核對設定目錄。','Local service started and profile verified.'));
      await ask('請回辦公室重新查詢，按 Enter 離開。','Retry in Office. Press Enter to close.');
    }
  } finally { rl.close(); }
}
main().catch(error => {
  const messages = {
    session: ['會話 ID 格式有誤。請從員工視窗複製完整 ID。','Invalid session ID. Copy the complete ID from the worker.'],
    occupied: ['會話仍在使用中。請先完成或取消該工作並交還會話，稍後再試。','Session is busy. Finish and release it first.'],
    missing: ['在此供應商找不到可用的會話。請核對供應商、ID 或封存狀態。','No available session. Check the provider, ID and archive status.'],
    profile: ['原生設定目錄不符，已停止連線。請檢查供應商。','Profile mismatch. Check the provider.'],
    cwd: ['原工作目錄不存在或屬於受保護的資料夾。請在辦公室指定安全的專案目錄。','Original folder missing or protected. Select a safe project folder in Office.'],
    version: ['找不到這個供應商的原生 Codex 程式。請先開啟對應的 Codex 應用程式。','Open the matching native Codex application first.'],
    permission: ['無法核對唯讀與人工審核，已停止開啟。請在原生 Codex 核對這筆會話的權限。','Could not verify read-only and user review. Check native permissions.'],
    unsafe: ['原生權限超過唯讀範圍，已停止開啟。請先在對應的 Codex 核對。','Unsafe native policy. Check the session in the matching Codex app.'],
    encrypted: ['原生服務無法驗證加密內容。請回辦公室核對進度，必要時保留歷史並另開會話。','Encrypted content rejected. Check progress in Office before starting a separate session.'],
    protocol: ['原生服務回報無法核對，已停止開啟。','Unexpected native reply. Terminal not opened.'],
    terminal: ['原生終端機已離開。請先確認工作進度再重新連接。','Native terminal exited. Check progress before reconnecting.'],
    ERR_MODULE_NOT_FOUND: ['找不到正式建置，請先執行 npm.cmd run build。','Build missing. Run npm.cmd run build first.'],
  };
  const fallback = ['無法連上本機服務。請確認對應的 Codex 已啟動並完成登入。','Check that the matching Codex app is running and signed in.'];
  console.error(t(...(Object.hasOwn(messages,error?.code) ? messages[error.code] : fallback)));
  process.exitCode = 1;
});
