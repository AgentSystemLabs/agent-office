import path from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { isThreadId } from '../../shared/codex-office.js';
import type { CodexEnvironment } from '../../shared/providers.js';
import { claim, inspectSession, loaded, workingFolder } from './history.js';
import { checkedProfile, nativeBinary, nativeId, OfficeError, withNative, type Rpc } from './rpc.js';
import { effective, requirePolicy, verifyWorkspace } from './permissions.js';

/** Only bundled, local CLI tools. The browser cannot start a process or select its flags. */
function tools(provider: CodexEnvironment) {
  const env = checkedProfile(provider);
  const executable = nativeBinary(provider);
  const expected = path.join(env.CODEX_HOME, 'packages', 'app-server-daemon', 'current', 'bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
  if (path.relative(executable, expected) || !existsSync(expected)) throw new OfficeError('version');
  return { env, executable };
}

export function resumeArgs(id: string, cwd: string) {
  if (!isThreadId(id)) throw new OfficeError('session');
  // unix:// selects this profile's local transport. No TCP, address argument, prompt or key.
  return ['resume', '--remote', 'unix://', '--sandbox', 'read-only', '--ask-for-approval', 'on-request',
    '--no-alt-screen', '--cd', cwd, id];
}

/** --ask-for-approval governs when to ask, not who reviews. The Windows TUI can
 * retain auto_review from a previous session despite an explicit read-only sandbox.
 * Bind and verify the reviewer on this single unloaded thread before opening the TUI.
 * No input, changes to a global profile, trust decision or history hydration. */
export async function prepareTerminal(rpc: Rpc, provider: CodexEnvironment, id: string) {
  const row = await inspectSession(rpc, provider, id);
  const cwd = workingFolder(row.cwd, '', row.cwd);
  const prior = await lastIdleTurn(rpc, id);
  const current = await inspectSession(rpc, provider, id);
  if (current.updatedAt !== row.updatedAt || path.relative(row.cwd, current.cwd)) throw new OfficeError('occupied');
  const result = await rpc.request('thread/resume', {
    threadId: id, excludeTurns: true, modelProvider: nativeId(provider), cwd, runtimeWorkspaceRoots: [cwd],
    permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user',
    config: { thread_unload_delay_secs: 0 },
  });
  const thread = result.thread;
  if (thread?.id !== id || thread.modelProvider !== nativeId(provider) || result.modelProvider !== nativeId(provider) ||
      thread.parentThreadId || thread.attachedToThreadId || thread.ephemeral) throw new OfficeError('profile');
  try {
    if (thread.status?.type !== 'idle' || thread.canAcceptDirectInput !== true) throw new OfficeError('occupied');
    if (typeof result.cwd !== 'string' || path.relative(cwd, result.cwd)) throw new OfficeError('cwd');
    verifyWorkspace(result, cwd);
    requirePolicy(effective(result), 'read-only', false);
    if (prior !== await lastIdleTurn(rpc, id)) throw new OfficeError('occupied');
  } finally {
    const reply = await rpc.request('thread/unsubscribe', {threadId: id});
    if (reply.status !== 'unsubscribed' && reply.status !== 'notLoaded') throw new OfficeError('occupied');
  }
  // Release only our own subscription. Never steal a thread from an intervening client.
  for (let i=0; i<15 && (await loaded(rpc)).has(id); i++) await delay(100);
  const final = await inspectSession(rpc, provider, id);
  if (path.relative(cwd, workingFolder(final.cwd, '', final.cwd))) throw new OfficeError('cwd');
  return cwd;
}

async function lastIdleTurn(rpc: Rpc, threadId: string) {
  const page = await rpc.request('thread/turns/list', { threadId, limit:1, sortDirection:'desc', itemsView:'notLoaded', deferImages:true });
  if (!Array.isArray(page.data)) throw new OfficeError('protocol');
  const last = page.data[0];
  if (last && (!isThreadId(last.id) || !['completed','failed','interrupted'].includes(last.status))) throw new OfficeError('occupied');
  return last?.id as string | undefined;
}

export async function resumeTerminal(provider: CodexEnvironment, id: string, onWait?: () => void) {
  const { env, executable } = tools(provider);
  const release = await claim(id);
  try {
    const cwd = await withNative(provider, rpc => prepareTerminal(rpc, provider, id));
    const args = resumeArgs(id, cwd);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, args, { env, cwd, stdio: 'inherit', shell: false });
      // Ctrl+C is for the interactive Codex terminal. Retain the office reservation until exit.
      const hold = () => {};
      process.on('SIGINT', hold);
      child.once('error', () => reject(new OfficeError('connection')));
      child.once('close', code => {
        process.off('SIGINT', hold);
        if (code === 0) resolve();
        else reject(new OfficeError('terminal'));
      });
    });
    // Some TUI versions keep their daemon thread loaded for about a minute after /exit.
    // Observe the ID only. Do not unsubscribe another client or tell Office it can resume early.
    return await withNative(provider, async rpc => {
      for (let i = 0; i < 80; i++) {
        if (!(await loaded(rpc)).has(id)) return true;
        if (!i) onWait?.();
        await delay(1000);
      }
      return false;
    });
  } finally { release(); }
}

/** Start on an explicit local confirmation only. Never restart, bootstrap, update, change an
 * existing setting or enable remote access. A live daemon is left entirely alone. */
export async function startLocalProvider(provider: CodexEnvironment) {
  const { env, executable } = tools(provider);
  const available = () => withNative(provider, async () => true).catch(err => {
    if (!(err instanceof OfficeError && err.code === 'connection')) throw err;
    return false;
  });
  if (await available()) return 'running';
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, ['app-server', 'daemon', 'start'], {
      cwd: env.CODEX_HOME, env, stdio: 'ignore', windowsHide: true, timeout: 30000, shell: false,
    });
    child.once('error', () => reject(new OfficeError('connection')));
    child.once('close', code => code === 0 ? resolve() : reject(new OfficeError('connection')));
  });
  for (let i = 0; i < 6; i++) {
    await delay(500);
    if (await available()) return 'started';
  }
  throw new OfficeError('connection');
}
