/** The login pages handle one-time links. Switching language must never reload the page.
 * Bind only the original interface text and explicit messages, never user-supplied values. */
const key = 'agent-office-language';
let chinese = true;
try { chinese = localStorage.getItem(key) !== 'en'; } catch { /* private browsing */ }

const messages = new Map<string, string>([
  ['Agent Office · Sign in', 'Agent Office · 登入'], ['Agent Office · Join', 'Agent Office · 加入'],
  ['Agent Office · Your password', 'Agent Office · 您的密碼'],
  ["Knock knock. What's the password?", '請輸入辦公室密碼'],
  ['Knock knock. Who is it?', '請輸入姓名與密碼'],
  ['Knock knock. Who is it? Sign in with your own account.', '請用個人帳號登入'],
  ['Your name', '您的姓名'], ['Password', '密碼'], ['Come on in', '登入辦公室'],
  ['Came in with the shared office password? Leave your name blank.', '使用辦公室共用密碼時，姓名請留空。'],
  ['Only office administrators can use native sessions', '這是個人雙供應商辦公室，請使用本機管理員帳號登入。'],
  ['Wrong password', '密碼錯誤'], ['Wrong name or password', '姓名或密碼錯誤'],
  ['Wrong password. With an account of your own, type your name too.', '密碼錯誤。使用個人帳號請一併輸入姓名。'],
  ['Sign in with your name and your own password', '請輸入您的姓名及個人密碼'],
  ['That sign-in link was already used. Sign in with the office password.', '這個登入連結已使用，請改用辦公室密碼。'],
  ['Could not sign in', '無法登入'], ['Bad request', '請求格式有誤'],
  ['Server unreachable', '無法連上伺服器'], ['Server unreachable.', '無法連上伺服器。'],
  ['Too many attempts. Try again in a few minutes.', '嘗試次數過多，請過幾分鐘再試。'],
  ["You're invited 🎉", '您受邀加入辦公室 🎉'], ['Checking your invite…', '正在檢查邀請…'],
  ['Pick a password', '設定密碼'], ['Once more', '再次輸入密碼'],
  ["At least 8 characters. It's yours alone: nobody else in the office ever sees it.", '請至少輸入 8 個字元。其他成員看不到您的個人密碼。'],
  ['Make my account', '建立個人帳號'], ['Go to sign in →', '前往登入 →'],
  ['This link is missing its invite code. Ask whoever sent it for the whole link.', '缺少邀請碼，請向邀請人索取完整連結。'],
  ['This invite link does not work.', '邀請連結無效。'],
  ['This invite link has expired or was already used. Ask whoever sent it for a new one.', '邀請已過期或已使用，請向邀請人索取新連結。'],
  ['This invite link has expired or was already used. Ask for a new one.', '邀請已過期或已使用，請索取新連結。'],
  ['This invite link was just used. Ask for a new one.', '此邀請剛被使用，請索取新連結。'],
  ['Pick a name', '請選擇姓名'], ['Pick a password of at least 8 characters', '密碼至少需要 8 個字元'],
  ['That password is too long', '密碼太長'], ["Those passwords don't match", '兩次輸入的密碼不一致'],
  ['Could not make your account', '無法建立帳號'],
  ['Your office is ready 🎉', '辦公室已準備就緒 🎉'], ['Unlocking…', '正在解鎖…'],
  ['Write this password down now.', '請立即記下這組密碼。'],
  ['It is shown this one time only — the office keeps just a hash and can never display it again. Share it with teammates you invite.', '密碼只顯示這一次。系統只保留雜湊值，無法再次顯示。請只分享給受邀成員。'],
  ['Copy', '複製'], ['Copied ✓', '已複製 ✓'], ['I saved it somewhere safe', '我已妥善保存密碼'],
  ['Enter the office', '進入辦公室'], ['One last thing before you walk in:', '進入前請先保存密碼'],
  ['This link is missing its claim token.', '連結中缺少領取憑證。'],
  ['Could not unlock the office.', '無法解鎖辦公室。'],
  ['This office has already been claimed. Sign in with the password you saved.', '這間辦公室已完成領取，請用先前保存的密碼登入。'],
  ['That claim link is not valid.', '領取連結無效。'],
]);

const renderers = new Map<Node, () => void>();
export function accessText(node: Node, english: string, translated?: string) {
  const render = () => {
    const duplicate = /^There's already an account called (.+)$/.exec(english);
    const tw = translated ?? messages.get(english) ?? (duplicate ? '此帳號已存在：' + duplicate[1] : english);
    node.textContent = chinese ? tw : english;
  };
  renderers.set(node, render);
  render();
}

const button = document.createElement('button');
button.type = 'button';
button.className = 'mini access-language';
const paint = () => {
  document.documentElement.lang = chinese ? 'zh-TW' : 'en';
  button.textContent = chinese ? 'English' : '繁體中文';
  renderers.forEach(render => render());
};
const englishOriginal = new Map([...messages].map(([en, tw]) => [tw, en]));
const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT);
for (let node = walker.nextNode(); node; node = walker.nextNode()) {
  const value = node.nodeValue?.trim();
  if (value && (messages.has(value) || englishOriginal.has(value))) accessText(node, englishOriginal.get(value) ?? value);
}
button.addEventListener('click', () => {
  chinese = !chinese;
  try { localStorage.setItem(key, chinese ? 'zh-TW' : 'en'); } catch { /* keep in memory */ }
  paint();
});
// Browser validation normally uses the OS language. Give these fields the page's own message.
for (const input of document.querySelectorAll<HTMLInputElement>('form input')) {
  input.addEventListener('invalid', () => {
    input.setCustomValidity('');
    if (!chinese) return;
    if (input.validity.valueMissing) input.setCustomValidity('請填寫此欄位。');
    else if (input.validity.tooShort) input.setCustomValidity('請至少輸入 ' + input.minLength + ' 個字元。');
  });
  input.addEventListener('input', () => input.setCustomValidity(''));
}
document.querySelector('.card')?.prepend(button);
paint();
