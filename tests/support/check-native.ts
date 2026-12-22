/** Offline CLI smoke test. Empty private homes, bundled catalogue only. No login, prompt or hook approval. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { codexEnvironmentArgs } from '../../src/server/codex-environments.js';
import { codexHookArgs, writeCodexHook } from '../../src/server/codex.js';
import { codexMcpArgs } from '../../src/server/office-workers.js';
import { binScript } from '../../src/server/workers/process.js';

const executable = process.argv[2] || 'codex';
const cwd = mkdtempSync(path.join(tmpdir(), 'office-codex-check-'));
try {
  const hook = writeCodexHook(cwd);
  const env: NodeJS.ProcessEnv = { CODEX_HOME: cwd, HOME: cwd, USERPROFILE: cwd };
  for (const key of ['PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'PATHEXT']) env[key] = process.env[key];
  const run = (args: string[]) => execFileSync(executable, args, {
    cwd, env, timeout: 15000, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  console.log(run(['--version']).trim());
  for (const provider of ['codex-plus', 'codex-fly'] as const) {
    const flags = [...codexEnvironmentArgs(provider, true), '-c', 'sandbox_workspace_write.network_access=false',
      ...codexHookArgs(hook), ...codexMcpArgs(binScript('office-workers.js')!)];
    const data = JSON.parse(run([...flags, 'debug', 'models', '--bundled']));
    if (!Array.isArray(data.models)) throw new Error('CLI 未回傳有效的模型清單');
    console.log(provider, '原生 CLI 接受設定。僅檢查內建目錄格式，未驗證供應商支援。');
  }
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
}
