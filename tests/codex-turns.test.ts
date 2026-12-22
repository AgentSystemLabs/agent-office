import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { codex } from '../src/server/providers/codex.js';
import type { WorkerHandle } from '../src/server/workers/types.js';
import type { WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';

function agent() {
  const state = codex.createState!();
  const info = { status: 'untracked', provider: 'codex-fly' } as WorkerInfo;
  const handle = {
    state, info, running: true,
    setStatus(status: WorkerStatus) { info.status = status; },
    scheduleScan() {}, persist() {}, emit() {}, notePrompt() {}, noteTool() {}, clearTask() {},
  } as WorkerHandle<typeof state>;
  const hook = (event: string, turn_id?: string, fields = {}) =>
    codex.hook!.handle(handle, event, { session_id: 'root', turn_id, ...fields });
  return { handle, hook, info, state, scan: () => codex.usage!.scan!(handle) };
}

test('only the native terminal accepts input during Codex setup and approval', () => {
  for (const status of ['starting', 'untracked', 'needs_input'] as const) assert.equal(codex.canPaste!(status), false);
  for (const status of ['idle', 'working', 'failed', 'cancelled', 'done'] as const) assert.equal(codex.canPaste!(status), true);
});

test('late hooks cannot relight a completed turn or dismiss another prompt', () => {
  const { hook, info } = agent();
  hook('SessionStart');
  assert.equal(info.status, 'idle');
  hook('UserPromptSubmit', 'one');
  hook('PreToolUse', 'one', { tool_name: 'Bash', tool_use_id: 'a' });
  hook('PreToolUse', 'one', { tool_name: 'Bash', tool_use_id: 'b' });
  hook('PermissionRequest', 'one', { tool_name: 'Bash', tool_use_id: 'a' });
  assert.equal(info.status, 'needs_input');
  hook('SessionStart', undefined, { source: 'compact' });
  assert.equal(info.status, 'needs_input');
  hook('PostToolUse', 'one', { tool_use_id: 'a' });
  assert.equal(info.status, 'working');
  assert.equal(info.activity, undefined);
  hook('PermissionRequest', 'one', { tool_name: 'Bash' });
  hook('Stop', 'one');
  assert.equal(info.status, 'done');
  assert.equal(info.activity, undefined);
  for (const event of ['PermissionRequest', 'PostToolUse', 'Interrupt']) assert.equal(hook(event, 'one'), false);
  assert.equal(info.status, 'done');
  hook('UserPromptSubmit', 'two');
  hook('PreToolUse', 'two', { tool_name: 'functions.request_user_input_async', tool_use_id: 'c' });
  assert.equal(hook('Stop', 'one'), false);
  assert.equal(hook('Stop', 'two', { session_id: 'other' }), false);
  assert.equal(hook('Stop', 'two', { agent_id: 'child' }), false);
  assert.equal(info.status, 'needs_input');
  hook('Interrupt', 'two');
  assert.equal(info.status, 'cancelled');
  assert.equal(info.activity, undefined);
  hook('SessionStart', undefined, { source: 'clear', session_id: 'fresh' });
  assert.equal(info.status, 'idle');
});

test('the hooked rollout alone can end a matching turn without a Stop callback', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'codex-turns-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, 'sessions'));
  const transcript = path.join(home, 'sessions', 'rollout-today-root.jsonl');
  const append = (payload: object) => appendFileSync(transcript, JSON.stringify({ type: 'event_msg', payload }) + '\n');
  writeFileSync(transcript, JSON.stringify({ type: 'session_meta', payload: { id: 'root' } }) + '\n');
  const { state, hook, info, scan } = agent();
  state.home = home;
  hook('SessionStart', undefined, { transcript_path: transcript });
  for (const [turn_id, payload, expected] of [
    ['one', { type: 'task_complete' }, 'done'],
    ['two', { type: 'turn_complete', error: { message: 'omitted' } }, 'failed'],
    ['three', { type: 'turn_aborted' }, 'cancelled'],
  ] as const) {
    hook('UserPromptSubmit', turn_id);
    hook('PermissionRequest', turn_id, { tool_name: 'Bash' });
    append({ type: 'task_complete', turn_id: 'previous' });
    append({ type: 'stream_error', turn_id });
    append({ type: 'task_complete', turn_id, agent_id: 'child' });
    scan();
    assert.equal(info.status, 'needs_input');
    assert.equal(codex.usage!.save!(state).codexActiveTurn, turn_id);
    append({ ...payload, turn_id });
    scan();
    assert.equal(info.status, expected);
    assert.equal(info.activity, undefined);
    assert.equal(state.pending.size, 0);
    assert.equal(state.permissionUnknown, false);
    assert.equal(hook('PermissionRequest', turn_id), false);
    assert.equal(JSON.stringify(info).includes('omitted'), false);
  }
});
