import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CODEX_EFFORTS, isAgentEffort, isValidCodexModel, type AgentEffort, type CodexEnvironment, type ModelOption } from '../../shared/providers.js';
import type { OfficeCapabilities, PermissionMode } from '../../shared/codex-office.js';
import { nativeBinary, nativeId, proxyEnv, withNative, OfficeError, type Json, type Rpc } from './rpc.js';

const run = promisify(execFile);
const observed = new Map<CodexEnvironment, Map<string, Set<AgentEffort>>>();

/** Evidence is scoped to a live profile and expires with the office, never an API certification. */
export function recordCompletion(provider: CodexEnvironment, model?: string, effort?: AgentEffort) {
  if (!isValidCodexModel(model)) return;
  const rows = observed.get(provider) ?? new Map<string, Set<AgentEffort>>();
  observed.set(provider, rows);
  if (rows.size >= 300 && !rows.has(model)) rows.delete(rows.keys().next().value!);
  const levels = rows.get(model) ?? new Set<AgentEffort>();
  rows.set(model, levels);
  if (isAgentEffort(effort)) levels.add(effort);
}

export function withEvidence(provider: CodexEnvironment, models: ModelOption[]): ModelOption[] {
  const copy = new Map(models.map(m => [m.id, { ...m }]));
  for (const [id, levels] of observed.get(provider) ?? []) {
    const prior = copy.get(id);
    copy.set(id, { ...(prior ?? { id, source: 'observed' as const, efforts: [...levels] }), completed: [...levels] });
  }
  return [...copy.values()];
}

export async function nativeModels(rpc: Rpc, provider: CodexEnvironment): Promise<ModelOption[]> {
  const result = new Map<string, ModelOption>();
  let cursor: string | undefined;
  for (let page = 0; page < 12; page++) {
    const list = await rpc.request('model/list', { modelProvider: nativeId(provider), limit: 100, cursor, includeHidden: false });
    if (!Array.isArray(list.data)) throw new OfficeError('protocol');
    for (const row of list.data) {
      const id = row?.model ?? row?.id;
      if (row?.hidden || !isValidCodexModel(id) || result.has(id)) continue;
      const name = typeof row.displayName === 'string' && /^[^\p{Cc}\p{Cf}]{1,80}$/u.test(row.displayName) ? row.displayName : undefined;
      const entries = Array.isArray(row.supportedReasoningEfforts) ? row.supportedReasoningEfforts : [];
      const efforts = CODEX_EFFORTS.filter(e => entries.some((item: Json | string) =>
        (typeof item === 'string' ? item : item?.reasoningEffort) === e));
      result.set(id, { id, source: 'native', efforts, ...(name && name !== id ? { name } : {}), ...(row.isDefault === true && { isDefault: true }) });
    }
    if (typeof list.nextCursor !== 'string' || !list.nextCursor || list.nextCursor === cursor) break;
    cursor = list.nextCursor;
  }
  return withEvidence(provider, [...result.values()]);
}

/** A typed, unknown id is allowed. It cannot inherit the previous model's level. */
export async function checkSelection(rpc: Rpc, provider: CodexEnvironment, model?: string, effort?: AgentEffort) {
  if (model !== undefined && !isValidCodexModel(model)) throw new OfficeError('model');
  if (effort === undefined) return;
  if (!model || !isAgentEffort(effort)) throw new OfficeError('effort');
  const catalogue = await nativeModels(rpc, provider);
  if (!catalogue.find(m => m.id === model)?.efforts?.includes(effort)) throw new OfficeError('effort');
}

const versions = new Map<string, Promise<{ version?: string; auto: boolean }>>();
function versionInfo(provider: CodexEnvironment) {
  const bin = nativeBinary(provider);
  const key = provider + ':' + bin;
  let found = versions.get(key);
  if (!found) {
    const options = { env: proxyEnv(provider), windowsHide: true, timeout: 5000, maxBuffer: 100_000 };
    found = (async () => {
      const help = await run(bin, ['--help'], options);
      const v = await run(bin, ['--version'], options);
      return { auto: /(?:^|\s)--approve-for-me(?:\s|$)/.test(help.stdout), version: v.stdout.match(/\b\d+\.\d+\.\d+\b/)?.[0] };
    })().catch(() => ({ auto: false }));
    versions.set(key, found);
  }
  return found;
}

export async function supportedModes(rpc: Rpc, provider: CodexEnvironment): Promise<OfficeCapabilities> {
  const modes: PermissionMode[] = ['inherit'];
  const { version, auto } = await versionInfo(provider);
  const profiles = await rpc.request('permissionProfile/list', {}).catch(() => ({ data: [] }));
  const allowed = (id: string) => Array.isArray(profiles.data) && profiles.data.some((e: Json) => e.id === id && e.allowed === true);
  if (allowed(':read-only')) modes.push('read-only');
  if (allowed(':workspace')) {
    modes.push('workspace');
    if (auto) modes.push('auto-review');
  }
  if (allowed(':danger-full-access')) modes.push('full');
  return { modes, provider, version, available: true };
}

export async function capabilities(provider: CodexEnvironment): Promise<OfficeCapabilities> {
  return withNative(provider, rpc => supportedModes(rpc, provider)).catch(() => ({ provider, available: false, modes: ['inherit'] }));
}
