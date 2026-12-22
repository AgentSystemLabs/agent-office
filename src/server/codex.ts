import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CODEX_EFFORTS, isAgentEffort, type AgentEffort } from '../shared/providers.js';

export const CODEX_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PermissionRequest',
  'Stop',
  'Interrupt',
] as const;

// Older Office bridges may send explicit failures/cancellations. Do not register
// these as native hooks: Codex uses Interrupt and the root rollout for those.
export type CodexHookEventName = (typeof CODEX_HOOK_EVENTS)[number] | 'StopFailure' | 'StopCancelled';

/** The bounded event shape forwarded to the worker bridge. */
export interface CodexHookEvent {
  sessionId: string;
  event: CodexHookEventName;
  source?: string;
  prompt?: string;
  tool?: string;
  toolUseId?: string;
  turnId?: string;
  model?: string;
  effort?: AgentEffort;
  /** Only the server-side metric reader uses this path; never sent to browsers. */
  transcriptPath?: string;
}

const MAX_ID = 160;
const MAX_TEXT = 20_000;
const EVENT_SET = new Set<string>([...CODEX_HOOK_EVENTS, 'StopFailure', 'StopCancelled']);

function bounded(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text && text.length <= max ? text : undefined;
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate and compact a native Codex hook payload. Transcript paths are passed only to the
 * server-side metric reader; message bodies and other unknown fields are discarded. Events carrying an agent id/type are subagent-scoped and are ignored;
 * Codex reports those hooks with the root session id, so adopting them would corrupt root state.
 */
export function normalizeCodexHook(event: string, payload: unknown): CodexHookEvent | undefined {
  if (!EVENT_SET.has(event) || !isRecord(payload)) return undefined;
  if (hasText(payload.agent_id) || hasText(payload.agent_type)) return undefined;

  const sessionId = bounded(payload.session_id, MAX_ID);
  // This becomes a positional argument to codex resume.
  if (!sessionId || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(sessionId)) return undefined;
  const result: CodexHookEvent = { sessionId, event: event as CodexHookEventName };

  const transcriptPath = bounded(payload.transcript_path, 4096);
  if (transcriptPath) result.transcriptPath = transcriptPath;
  const turnId = bounded(payload.turn_id, MAX_ID);
  if (turnId) result.turnId = turnId;
  const model = bounded(payload.model, 128);
  if (model && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) result.model = model;
  const effort = payload.model_reasoning_effort ?? payload.effort;
  if (isAgentEffort(effort)) result.effort = effort;
  if (event === 'SessionStart') {
    const source = bounded(payload.source, MAX_ID);
    if (source) result.source = source;
  } else if (event === 'UserPromptSubmit') {
    const prompt = bounded(payload.prompt, MAX_TEXT);
    if (prompt) result.prompt = prompt;
  } else if (event === 'PreToolUse' || event === 'PostToolUse' || event === 'PermissionRequest') {
    const tool = bounded(payload.tool_name, MAX_ID);
    if (tool) result.tool = tool;
    const toolUseId = bounded(payload.tool_use_id, MAX_ID);
    if (toolUseId) result.toolUseId = toolUseId;
  }
  return result;
}

/** Alias for callers that only need a validity check. */
export function validateCodexHook(event: string, payload: unknown): boolean {
  return !!normalizeCodexHook(event, payload);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

/**
 * Build the CLI config overrides for all lifecycle hooks. The command is encoded as a TOML basic
 * string so paths containing spaces remain valid; the command itself is shell-quoted.
 */
export function codexHookArgs(hookPath: string): string[] {
  const args: string[] = [];
  for (const event of CODEX_HOOK_EVENTS) {
    const argv = [process.execPath, hookPath, event];
    // Codex runs command hooks through PowerShell on Windows.
    const command = process.platform === 'win32'
      ? '& ' + argv.map((arg) => "'" + arg.replaceAll("'", "''") + "'").join(' ')
      : argv.map(shellQuote).join(' ');
    const config = `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=3}]}]`;
    args.push('-c', config);
  }
  return args;
}

/**
 * A worker's own model and reasoning effort on Codex's command line. Codex takes --model only once,
 * so one the office's --agent-args set gives way to the worker's; the effort is a config override,
 * and the last of those wins.
 */
export function codexModelArgs(args: string[], model?: string, effort?: AgentEffort): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (model && (arg === '-m' || arg === '--model')) i++;
    else if (!model || !(arg.startsWith('--model=') || /^-m./.test(arg))) out.push(arg);
  }
  if (model) out.push('--model', model);
  if (effort) out.push('-c', `model_reasoning_effort=${JSON.stringify(effort)}`);
  return out;
}

/** Write the stable, self-contained helper invoked by Codex's native command hooks. */
export function writeCodexHook(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const version = createHash('sha256').update(CODEX_HOOK_SOURCE).digest('hex').slice(0, 12);
  for (const suffix of ['', '-' + version]) {
    const file = path.join(dataDir, 'agent-office-codex-hook' + suffix + '.cjs');
    if (existsSync(file)) {
      const stat = lstatSync(file);
      if (stat.isFile() && stat.nlink === 1 && stat.size === Buffer.byteLength(CODEX_HOOK_SOURCE) &&
          readFileSync(file, 'utf8') === CODEX_HOOK_SOURCE) return file;
      continue;
    }
    writeFileSync(file, CODEX_HOOK_SOURCE, { flag: 'wx', mode: 0o600 });
    chmodSync(file, 0o600);
    return file;
  }
  throw new Error('Office hook content differs. Review the helper before continuing.');
}

/** The helper only reads bounded hook stdin and the worker bridge environment. */
export const CODEX_HOOK_SOURCE = String.raw`'use strict';
const MAX = 64 * 1024;
const EVENTS = new Set(${JSON.stringify(CODEX_HOOK_EVENTS)});
const EFFORTS = new Set(${JSON.stringify(CODEX_EFFORTS)});
const MAX_ID = 160;
const MAX_TEXT = 20000;
const allowed = (value, max) => typeof value === 'string' && value.trim() && value.trim().length <= max ? value.trim() : undefined;
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const finish = (ok) => { if (ok) process.stdout.write('{}'); };
const event = process.argv[2];
let size = 0;
let overflow = false;
const chunks = [];
process.stdin.on('data', (chunk) => {
  if (overflow) return;
  size += chunk.length;
  if (size > MAX) { overflow = true; return; }
  chunks.push(chunk);
});
process.stdin.on('error', () => finish(false));
process.stdin.on('end', async () => {
  if (overflow || !EVENTS.has(event)) return finish(false);
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return finish(false); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return finish(false);
  if (hasText(input.agent_id) || hasText(input.agent_type)) return finish(false);
  const session = allowed(input.session_id, MAX_ID);
  if (!session || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(session)) return finish(false);
  const body = { session_id: session, hook_event_name: event };
  const source = event === 'SessionStart' ? allowed(input.source, MAX_ID) : undefined;
  const prompt = event === 'UserPromptSubmit' ? allowed(input.prompt, MAX_TEXT) : undefined;
  const tool = event === 'PreToolUse' || event === 'PostToolUse' || event === 'PermissionRequest' ? allowed(input.tool_name, MAX_ID) : undefined;
  const toolUseId = event === 'PreToolUse' || event === 'PostToolUse' || event === 'PermissionRequest' ? allowed(input.tool_use_id, MAX_ID) : undefined;
  const transcript = allowed(input.transcript_path, 4096);
  const turn = allowed(input.turn_id, MAX_ID);
  const model = allowed(input.model, 128);
  if (source) body.source = source;
  if (prompt) body.prompt = prompt;
  if (tool) body.tool_name = tool;
  if (toolUseId) body.tool_use_id = toolUseId;
  if (turn) body.turn_id = turn;
  if (model && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) body.model = model;
  const effort = input.model_reasoning_effort ?? input.effort;
  if (EFFORTS.has(effort)) body.effort = effort;
  if (transcript) body.transcript_path = transcript;
  const base = process.env.AGENT_OFFICE_HOOK_URL;
  const token = process.env.AGENT_OFFICE_HOOK_TOKEN;
  const worker = process.env.AGENT_OFFICE_WORKER_ID;
  if (!base || !token || !worker) return finish(false);
  try {
    const url = new URL('/hooks/codex', base);
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)) return finish(false);
    url.searchParams.set('worker', worker);
    url.searchParams.set('event', event);
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });
    finish(response.ok);
  } catch { finish(false); }
});
`;
