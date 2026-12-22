import path from 'node:path';
import type { CodexChoice, EffectivePermission, PermissionMode } from '../../shared/codex-office.js';
import { isPermission, isThreadId } from '../../shared/codex-office.js';
import { isCodexEnvironment, type CodexEnvironment } from '../../shared/providers.js';
import { supportedModes } from './catalogue.js';
import { nativeEnabled, nativeId, OfficeError, type Rpc, type Json } from './rpc.js';

/** The confirmation is intentionally tied to one interactive hire or change. An omitted choice
 * never enables full access. A queued job may not request it at all. */
export function validateChoice(provider: unknown, choice: CodexChoice | undefined, worktree = false) {
  if (choice === undefined) return;
  if (!nativeEnabled() || !isCodexEnvironment(provider)) return 'Native Codex integration is unavailable';
  if (!choice || typeof choice !== 'object' || !isPermission(choice.permission)) return 'Invalid Codex permission';
  if (choice.permission === 'full' && choice.confirmFull !== true) return 'Confirm full access for this worker first';
  if (choice.sessionId !== undefined && !isThreadId(choice.sessionId)) return 'Invalid Codex session';
  if (choice.cwd !== undefined && (typeof choice.cwd !== 'string' || !choice.cwd.trim() || choice.cwd.length > 4000)) return 'Invalid Codex working folder';
  if (worktree && (choice.sessionId || choice.cwd)) return 'Select either a separate worktree or a session folder';
}

export async function permissionArgs(rpc: Rpc, provider: CodexEnvironment, mode: PermissionMode, confirmed = false): Promise<Json> {
  if (!isPermission(mode) || (mode === 'full' && !confirmed)) throw new OfficeError('permission');
  if (mode === 'inherit') return {};
  if (!(await supportedModes(rpc, provider)).modes.includes(mode)) throw new OfficeError('unsupported');
  return {
    permissions: mode === 'full' ? ':danger-full-access' : mode === 'read-only' ? ':read-only' : ':workspace',
    approvalPolicy: 'on-request',
    approvalsReviewer: mode === 'auto-review' ? 'auto_review' : 'user',
  };
}

/** Check both the top-level start response and the environment shown in live settings/read.
 * The local office does not operate remote executors, or add writable folders on resume. */
export function verifyWorkspace(data: Json, cwd: string) {
  const same = (value: unknown) => typeof value === 'string' && path.isAbsolute(value) && !path.relative(cwd,value);
  const only = (roots: unknown) => Array.isArray(roots) && roots.length === 1 && same(roots[0]);
  if (data.runtimeWorkspaceRoots !== undefined && !only(data.runtimeWorkspaceRoots)) throw new OfficeError('cwd');
  const envs = (data.thread ?? data).environments;
  if (envs !== undefined && (!Array.isArray(envs) || envs.length !== 1 || envs[0]?.environmentId !== 'local' ||
      !same(envs[0].cwd) || !only(envs[0].runtimeWorkspaceRoots))) throw new OfficeError('cwd');
}

/** Only a reply from the native thread can populate "effective". Read both start and settings shapes. */
export function effective(data: Json): EffectivePermission {
  const sandbox = data.sandboxPolicy ?? data.sandbox;
  if (!['readOnly', 'workspaceWrite', 'dangerFullAccess', 'externalSandbox'].includes(sandbox?.type)) throw new OfficeError('permission');
  const approval = typeof data.approvalPolicy === 'string' ? data.approvalPolicy : data.approvalPolicy?.granular ? 'granular' : undefined;
  if (!['on-request','untrusted','on-failure','never','granular'].includes(approval ?? '') ||
      !['user','auto_review','guardian_subagent'].includes(data.approvalsReviewer)) throw new OfficeError('permission');
  const granules = data.approvalPolicy?.granular;
  if (approval === 'granular' && (!granules || typeof granules !== 'object' || Array.isArray(granules) ||
      Object.values(granules).some(x => typeof x !== 'boolean'))) throw new OfficeError('permission');
  for (const key of ['excludeTmpdirEnvVar','excludeSlashTmp']) {
    if (sandbox[key] !== undefined && typeof sandbox[key] !== 'boolean') throw new OfficeError('permission');
  }
  if (sandbox.writableRoots !== undefined && (!Array.isArray(sandbox.writableRoots) ||
      !sandbox.writableRoots.every((p: unknown) => typeof p === 'string' && !!p))) throw new OfficeError('permission');
  return {
    sandbox: sandbox.type, approval: approval!, reviewer: data.approvalsReviewer,
    ...(granules && { granular: Object.fromEntries(Object.keys(granules).sort().map(k => [k, granules[k]])) }),
    ...(sandbox.excludeTmpdirEnvVar !== undefined && {excludeTmpdirEnvVar:sandbox.excludeTmpdirEnvVar}),
    ...(sandbox.excludeSlashTmp !== undefined && {excludeSlashTmp:sandbox.excludeSlashTmp}),
    network: typeof sandbox.networkAccess === 'boolean' ? sandbox.networkAccess : sandbox.type === 'dangerFullAccess' ? true : undefined,
    writableRoots: Array.isArray(sandbox.writableRoots) ? sandbox.writableRoots.filter((p: unknown) => typeof p === 'string') : undefined,
    profile: typeof data.activePermissionProfile?.id === 'string' ? data.activePermissionProfile.id : undefined,
  };
}

/** Compare live native replies only. A second client must not be able to change
 * which operations require review under the same displayed profile name. */
export function samePolicy(a: EffectivePermission, b: EffectivePermission) {
  return a.sandbox === b.sandbox && a.approval === b.approval &&
    a.reviewer === b.reviewer && a.network === b.network && a.profile === b.profile &&
    a.excludeTmpdirEnvVar === b.excludeTmpdirEnvVar && a.excludeSlashTmp === b.excludeSlashTmp &&
    JSON.stringify(a.granular ?? {}) === JSON.stringify(b.granular ?? {}) &&
    JSON.stringify(a.writableRoots ?? []) === JSON.stringify(b.writableRoots ?? []);
}

export function requirePolicy(p: EffectivePermission, mode: PermissionMode, confirmed: boolean) {
  if (p.sandbox === 'externalSandbox' || (p.sandbox === 'dangerFullAccess' && !(mode === 'full' && confirmed))) throw new OfficeError('unsafe');
  if (mode === 'inherit') return;
  const box = mode === 'full' ? 'dangerFullAccess' : mode === 'read-only' ? 'readOnly' : 'workspaceWrite';
  // The built-in restricted profiles must not bring extra network access or writable roots.
  // Custom folder policies are available under the explicit "inherit" option above.
  if (mode !== 'full' && (p.network !== false || p.writableRoots?.length)) throw new OfficeError('permission');
  const expected = mode === 'full' ? ':danger-full-access' : mode === 'read-only' ? ':read-only' : ':workspace';
  if (p.profile && p.profile !== expected) throw new OfficeError('permission');
  const auto = p.reviewer === 'auto_review' || p.reviewer === 'guardian_subagent';
  if (p.sandbox !== box || p.approval !== 'on-request' || (mode === 'auto-review' ? !auto : p.reviewer !== 'user')) throw new OfficeError('permission');
}

/** A resumed thread can keep an old grant when the permission argument is omitted.
 * Sample this folder's native defaults without a task, login read or configuration edit.
 * Only unsubscribe a distinct ephemeral thread, never the thread being operated on. */
export async function inheritedSettings(rpc: Rpc, provider: CodexEnvironment, cwd: string, threadId: string, resume = false) {
  const check = await rpc.request('thread/start', { ephemeral: true, cwd, runtimeWorkspaceRoots: [cwd], modelProvider: nativeId(provider), config: { thread_unload_delay_secs: 0 } });
  const sample = check.thread;
  if (!isThreadId(sample?.id) || sample.id.toLowerCase() === threadId.toLowerCase() || sample.ephemeral !== true) throw new OfficeError('protocol');
  try {
    if (sample.modelProvider !== nativeId(provider) || sample.parentThreadId || sample.attachedToThreadId) throw new OfficeError('profile');
    if (sample.status?.type === 'active') throw new OfficeError('occupied');
    const policy = effective(check);
    requirePolicy(policy, 'inherit', false);
    if (check.modelProvider !== nativeId(provider)) throw new OfficeError('profile');
    if (typeof check.cwd !== 'string' || path.relative(cwd, check.cwd)) throw new OfficeError('cwd');
    verifyWorkspace(check, cwd);
    return {
      expected: policy,
      args: {
        // thread/resume accepts a mode, thread/settings/update accepts a policy object.
        ...(policy.profile ? { permissions: policy.profile } : resume ?
          { sandbox: policy.sandbox === 'readOnly' ? 'read-only' : 'workspace-write' } : { sandboxPolicy: check.sandbox }),
        approvalPolicy: check.approvalPolicy, approvalsReviewer: check.approvalsReviewer,
      },
    };
  } finally {
    const { status } = await rpc.request('thread/unsubscribe', { threadId: sample.id });
    if (status !== 'unsubscribed' && status !== 'notLoaded') throw new OfficeError('protocol');
  }
}

export async function hookStatus(rpc: Rpc, id: string) {
  const list = await rpc.request('hooks/list', { threadId: id }, 4000);
  if (!Array.isArray(list.data)) return;
  const hooks = list.data.flatMap((row: Json) => Array.isArray(row?.hooks) ? row.hooks : []);
  const known = ['system','user','project','mdm','sessionFlags','plugin','cloudRequirements','cloudManagedConfig','legacyManagedConfigFile','legacyManagedConfigMdm','unknown'];
  const counts: Record<string, number> = {};
  for (const h of hooks) if (typeof h.source === 'string') {
    const source = known.includes(h.source) ? h.source : 'unknown';
    counts[source] = (counts[source] ?? 0) + 1;
  }
  const modified = hooks.filter(h => h.trustStatus === 'modified').length;
  return {
    total: hooks.length,
    ...(Object.keys(counts).length && { sources: counts }),
    ...(modified && { modified }),
    disabled: hooks.filter(h => !h.enabled).length,
    review: hooks.filter(h => h.enabled && !['managed','trusted'].includes(h.trustStatus)).length,
  };
}
