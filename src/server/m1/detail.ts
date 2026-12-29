// Full text belongs only in the explicitly opened conversation, never a shared activity snapshot.
export function safeMessage(input: unknown): string {
  if (typeof input !== 'string') return '';
  const text = input.slice(0, 65536);
  if (/-----BEGIN|<\|(?:im_|endof)|<think(?:ing)?>|<environment_context>|<INSTRUCTIONS>|<system-reminder>/i.test(text))
    return '';
  const body = text
    .split(/\r?\n/)
    .map((line) => {
      if (line.trim() && !safeDetail(line)) return '[已隐藏敏感内容]';
      return line
        .replace(/(?:https?|wss?):\/\/\S+[?#]\S+/gi, '[链接]')
        .replace(/\b[A-Za-z0-9_+/=-]{32,}/g, '[已隐藏]')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');
    })
    .join('\n')
    .trim();
  return input.length > text.length ? body + '…（此条过长）' : body;
}

export function safeProse(input: unknown) {
  if (typeof input !== 'string') return '';
  // Tool labels are fixed values. Public prose needs additional filtering for copied snippets.
  const prose = input
    .slice(0, 4096)
    .split(/\x60{3}|~~~|<pre\b|<code\b/i)[0]
    .replace(/\x60[^\x60]*\x60/g, ' ')
    .replace(/\[([^\]]+)]\([^)]+\)/g, '$1');
  if (
    /\x60|(?:^|\s)(?:--?\w|[$>#])|\b(?:git|npm|pnpm|yarn|npx|node|python3?|curl|cmd|pwsh|powershell|bash|sh|rg|echo|sudo|docker|ssh|mvn|cargo|pip|wget|Get-Content|Set-Content|Invoke-\w+)\s+[\w./\\-]|(?:const|let|function|import)\s+\w+\s*[=(]|&&|\|\|/i.test(
      prose,
    )
  )
    return '';
  return safeDetail(prose);
}

// Only use with an explicit public summary, an allowlisted tool label or a basename.
// Never pass raw tool I/O, private reasoning or arbitrary transcript records here.
export function safeDetail(input: unknown): string {
  if (typeof input !== 'string') return '';
  const text = input.slice(0, 65536);
  if (
    /(?:-----BEGIN|Authorization\b|(?:api[_ -]?key|password|passwd|secret|token|cookie|凭据|口令|密码|令牌|密钥|access[_ -]?key)\s*["']?\s*[:=：]|Bearer\s+|[a-z]+:\/\/[^\s/]+@|(?:sk-|gh[pousr]_|github_pat_|swi_|xox[baprs]-|AIza)[\w-]{5,}|<\|(?:im_|endof)|<think(?:ing)?>)/i.test(
      text,
    )
  )
    return '';
  const line = text
    .replace(/\b(?:https?|file|wss?|ssh):\/\/[^\s)\]，。]+/giu, '[链接]')
    .replace(/(?:[a-z]:[\\/]|\\\\|(?<![\w./])\/(?=[\w.]))[^\r\n，。；、"'<>|`)\]]+/giu, '[本机路径]')
    .replace(/\b[^\s@]+@[^\s@]+\.[a-z]{2,}/gi, '[邮箱]')
    .replace(/\b[A-Za-z0-9_+/=-]{32,}/g, '[已隐藏]')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > 320 ? line.slice(0, 319) + '…' : line;
}
