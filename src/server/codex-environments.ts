import { lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import type { CodexEnvironment } from '../shared/providers.js';

/** Catalogue sources only. Never start an employee in one of these directories. */
export function codexEnvironmentHome(provider: CodexEnvironment): string {
  return provider === 'codex-plus'
    ? process.env.AGENT_OFFICE_PLUS_HOME || (process.platform === 'win32' ? 'D:\\AI\\codex-plus' : path.join(homedir(), '.codex-plus'))
    : process.env.AGENT_OFFICE_FLY_HOME || path.join(homedir(), '.codex');
}

/** Stable across office restarts and changes to a worker's desk, name and project checkout. */
export function codexWorkerHome(provider: CodexEnvironment, id: string): string {
  const base = process.env.AGENT_OFFICE_WORKER_HOMES || path.join(homedir(), '.agent-office-codex');
  return path.resolve(base, provider, /^[a-f0-9]{12}$/.test(id) ? id : 'invalid');
}

export function applyCodexEnvironment(provider: CodexEnvironment, env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    if (/^(?:OPENAI_|CODEX_|FEIYU_|CHATGPT_|.*(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN)$)/i.test(key)) delete env[key];
  }
  env.CODEX_HOME = codexEnvironmentHome(provider);
}

export function prepareCodexWorker(provider: CodexEnvironment, id: string, env: NodeJS.ProcessEnv) {
  if (!/^[a-f0-9]{12}$/.test(id)) throw new Error('無效的員工識別碼');
  applyCodexEnvironment(provider, env);
  const home = codexWorkerHome(provider, id);
  for (const dir of [path.dirname(path.dirname(home)), path.dirname(home), home]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('員工目錄不可使用符號連結');
  }
  env.CODEX_HOME = home;
}

/** Only a dedicated fly worker may use a stored API login. Discovery must never
 * route credentials from the user's default Codex home to a third party. */
export function codexEnvironmentArgs(provider: CodexEnvironment, worker = false): string[] {
  const common = worker ? ['-c', 'cli_auth_credentials_store="file"'] : [];
  if (provider === 'codex-fly') {
    return [
      ...common,
      '-c', 'model_provider="proxy"',
      '-c', 'model_providers.proxy.name="Feiyu"',
      '-c', 'model_providers.proxy.wire_api="responses"',
      '-c', 'model_providers.proxy.base_url="https://feiyuai.icu/v1"',
      ...(worker ? [
        '-c', 'forced_login_method="api"',
        '-c', 'model_providers.proxy.requires_openai_auth=true',
      ] : [
        '-c', 'model_providers.proxy.requires_openai_auth=false',
        '-c', 'model_providers.proxy.env_key="CODEX_DISCOVERY_DISABLED"',
      ]),
    ];
  }
  return [
    ...common,
    '-c', 'model_provider="openai"',
    '-c', 'forced_login_method="chatgpt"',
    '-c', 'chatgpt_base_url="https://chatgpt.com/backend-api/"',
    '-c', 'openai_base_url="https://chatgpt.com/backend-api/codex"',
  ];
}
