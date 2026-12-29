import { createHash } from 'node:crypto';
import { constants, lstatSync, type Stats } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { Activity, Conversation, WorkStep } from '../../shared/m1.js';
import { safeDetail, safeMessage, safeProse } from '../m1/detail.js';
import { conversationPage } from './conversation.js';

const recent = 300_000;
const recentLimit = 128;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const key = (id: string) => digest(id).slice(0, 24);

function projectKey(folder: string) {
  if (!folder) return '';
  const project = path.resolve(folder);
  return process.platform === 'win32' ? project.toLowerCase() : project;
}

function localPath(value: unknown) {
  if (typeof value !== 'string' || /[\x00-\x1f]/.test(value)) return '';
  // Windows stores some paths with the extended-length drive prefix.
  const file = value.replace(/^\\\\\?\\(?=[a-z]:\\)/i, '');
  if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file)) return '';
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(file)) return '';
  return path.normalize(file);
}

// Windows can leave mtime unchanged while a rollout is open. The thread index
// includes resumed sessions even when their original date folder is years old.
async function candidates(home: string, scope: 'recent' | 'ids' | 'linked' = 'recent') {
  const file = path.join(home, 'state_5.sqlite');
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const desktop = " FROM threads WHERE archived=0 AND originator='Codex Desktop' " +
      'AND updated_at>=? ORDER BY updated_at DESC LIMIT ?';
    if (scope === 'ids') return db.prepare('SELECT id' + desktop).all(1, 512);
    const cwd = db.prepare("SELECT 1 FROM pragma_table_info('threads') WHERE name='cwd'").get() ? 'cwd' : 'NULL';
    return db.prepare('SELECT id, rollout_path, updated_at, ' + cwd + ' AS cwd' + desktop)
      .all(scope === 'linked' ? 1 : Math.floor((Date.now() - recent) / 1000), scope === 'linked' ? 512 : recentLimit);
  } finally {
    db.close();
  }
}

// Match active board members against index IDs only. Do not open rollouts during this lookup.
export async function linkedThreads(home: string, hashes: ReadonlySet<string>): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!hashes.size) return result;
  for (const { id } of await candidates(home, 'ids')) {
    if (typeof id !== 'string' || !uuid.test(id)) continue;
    const hash = digest(id);
    if (hashes.has(hash)) result.set(hash, id);
  }
  return result;
}

function tool(name: unknown) {
  switch (name) {
    case 'exec': case 'js': return '执行代码';
    case 'exec_command': case 'shell': case 'shell_command': return '终端';
    case 'apply_patch': case 'edit_file': case 'write_file': return '编辑文件';
    case 'read_file': return '读取文件';
    case 'view_image': return '查看图片';
    case 'web__run': case 'search_web': return '查询资料';
    case 'mcp__swarm__board': case 'mcp__swarm__panel': return '查询团队看板';
    case 'mcp__swarm__work': return '更新团队任务';
    case 'mcp__swarm__post': case 'send_message': return '发送团队消息';
    case 'spawn_agent': case 'followup_task': return '成员协作';
    case 'mcp__cua_repl__js': case 'mcp__cua_driver__get_screenshot': return '浏览器检查';
    case 'wait': case 'wait_agent': case 'write_stdin': return '等待结果';
    default: return '其他工具';
  }
}

function callName(p: Record<string, unknown>) {
  if (p.name !== 'exec' || typeof p.input !== 'string') return p.name;
  // The desktop can wrap tools in exec. Match only explicit tool invocations, never evaluate the wrapper.
  return /\btools\.([a-z_][a-z0-9_]{0,63})\s*\(/.exec(p.input)?.[1] ?? p.name;
}

function commandLabel(command: unknown) {
  if (Array.isArray(command) && command.every(arg => typeof arg === 'string')) {
    const flag = command.findIndex(arg => /^(?:-c|-lc|-command)$/i.test(arg));
    command = flag >= 0 ? command[flag + 1] : command.slice(0, 3).join(' ');
  }
  if (typeof command !== 'string') return;
  // Only fixed operation names can leave the adapter, never a command or its arguments.
  return /^\s*((?:npm|pnpm|yarn) (?:run (?:build|typecheck|test|lint|dev)|test|install|ci)|git (?:status|diff|log|fetch|show)|node --test)(?=\s|$|[;&|])/.exec(command)?.[1];
}

function filename(value: unknown) {
  if (typeof value !== 'string') return;
  const name = path.win32.basename(value.trim());
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,95}\.(?:[cm]?[jt]sx?|vue|css|scss|html|json|md|txt|ya?ml|toml|py|go|rs|java|sh|ps1|cmd|sql|svg|png)$/iu.test(name)) return;
  if (!/password|secret|token|credential|api[_-]?key|cookie/i.test(name)) return name;
}

function object(value: unknown) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return; }
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function result(payload: Record<string, unknown>) {
  const output = object(payload.output);
  const header = typeof payload.output === 'string' &&
    /^(?:(?:Chunk ID|Wall time): [^\n]*\n){0,2}Process exited with code (-?\d{1,10})(?:\r?\n|$)/.exec(payload.output);
  const code = payload.exit_code ?? output?.exit_code ?? object(output?.metadata)?.exit_code ?? (header && Number(header[1]));
  if (typeof code === 'number' && Number.isInteger(code) && Math.abs(code) <= 0xffffffff)
    return (code === 0 ? '成功' : '失败') + ' · 退出码 ' + code;
  const success = payload.success ?? output?.success;
  if (typeof success === 'boolean') return success ? '执行成功' : '执行失败';
}

function hidden(p: Record<string, unknown>) {
  return p.hidden || p.internal || p.synthetic || p.visible === false;
}

function visibleToUser(p: Record<string, unknown>) {
  return !hidden(p) && (p.role == null || p.role === 'assistant') &&
    (p.phase == null || p.phase === 'commentary' || p.phase === 'final_answer') &&
    (p.channel == null || p.channel === 'commentary' || p.channel === 'final') &&
    (p.recipient == null || p.recipient === 'all');
}

function publicReply(p: Record<string, unknown>) {
  if (p.type !== 'message' || p.role !== 'assistant' || !p.phase || !visibleToUser(p) || !Array.isArray(p.content)) return;
  return p.content.filter(part => part?.type === 'output_text' && visibleToUser(part) && typeof part.text === 'string')
    .map(part => part.text).join('\n');
}

function workSteps(lines: string[], linked: boolean) {
  const steps: WorkStep[] = [];
  let report: { at: number; live: boolean; status: string; label: string } | undefined;
  const now = Date.now();
  for (const line of lines) {
    if (steps.length >= 12) break;
    const visible = /"phase"\s*:\s*"(?:commentary|final_answer)"/.test(line) && /"role"\s*:\s*"assistant"/.test(line);
    if (!visible && !/"type"\s*:\s*"(?:task_started|task_complete|turn_aborted|exec_command_end|patch_apply_end|(?:function|custom_tool)_call(?:_output)?)"/.test(line)) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const p = row?.payload;
    if (!p) continue;
    if (row.type === 'event_msg' && (p.type === 'task_started' || (steps.length && (p.type === 'task_complete' || p.type === 'turn_aborted')))) break;
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (!Number.isFinite(at) || at > now || (!linked && now - at > recent)) continue;
    const add = (kind: WorkStep['kind'], value: unknown) => {
      const text = safeDetail(value);
      if (text && steps.length < 12) steps.push({ at, kind, text });
    };
    if (row.type === 'response_item' && p.type === 'message' && !hidden(row)) {
      const text = safeProse(publicReply(p));
      if (text) {
        const live = p.phase === 'commentary';
        report ??= { at, live, status: live ? '处理中' : '已响应', label: live ? '更新进度' : '已回复' };
        add(live ? 'progress' : 'result', text);
      }
    } else if (row.type === 'event_msg' && (p.type === 'exec_command_end' || p.type === 'patch_apply_end')) {
      add('result', result(p));
      if (p.type === 'exec_command_end') add('tool', commandLabel(p.command));
      if (p.type === 'patch_apply_end') for (const file of Object.keys(p.changes ?? {}).slice(0, 4)) add('file', filename(file));
    } else if (row.type === 'response_item' && (p.type === 'function_call_output' || p.type === 'custom_tool_call_output')) {
      add('result', result(p));
    } else if (row.type === 'response_item' && (p.type === 'function_call' || p.type === 'custom_tool_call')) {
      const args = object(p.arguments) ?? object(p.input);
      const name = callName(p);
      const wrapper = p.name === 'exec' && typeof p.input === 'string' ? p.input : '';
      const wrapped = /\btools\.exec_command\(\s*\{\s*["']?cmd["']?\s*:\s*["'\x60]([^"'\x60\r\n]{1,120})/.exec(wrapper);
      const shell = ['exec_command', 'shell', 'shell_command'].includes(p.name);
      add('tool', commandLabel(shell ? args?.cmd ?? args?.command : wrapped?.[1]) ?? tool(name));
      if (['read_file', 'edit_file', 'write_file'].includes(p.name)) add('file', filename(args?.path ?? args?.file_path));
      if (name === 'apply_patch') {
        const patch = args?.patch ?? p.input;
        if (typeof patch === 'string') for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
          add('file', filename(match[1]));
          if (steps.length === 12) break;
        }
      }
    }
  }
  return { steps: steps.sort((a, b) => b.at - a.at), report };
}

function turnFolder(lines: string[]) {
  for (const line of lines) {
    if (!line.includes('"turn_context"')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.type === 'turn_context' && typeof row.payload?.cwd === 'string') return localPath(row.payload.cwd);
  }
}

function latest(lines: string[]) {
  let output: { at: number; callId: string } | undefined;
  for (const line of lines) {
    if (!/"type"\s*:\s*"(?:task_started|task_complete|turn_aborted|(?:function|custom_tool)_call(?:_output)?)"/.test(line)) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const at = typeof row?.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (!Number.isFinite(at)) return;
    const kind = row.payload?.type;
    if (row.type === 'event_msg') {
      if (kind === 'task_complete') return { at, status: '本轮结束', live: false, idle: true };
      if (kind === 'turn_aborted') return { at, status: '已中断', live: false, idle: true };
      if (kind === 'task_started') return { at, status: '处理中', live: true };
    } else if (row.type === 'response_item') {
      // Pair the output before reporting activity. A late result after an abort
      // must not restart the task or pick up a tool from another turn.
      if (kind === 'function_call' || kind === 'custom_tool_call') {
        if (output && output.callId !== row.payload.call_id) continue;
        return { at: output?.at ?? at, status: output ? '工具返回' : '执行工具', live: true, label: tool(callName(row.payload)) };
      }
      if (!output && (kind === 'function_call_output' || kind === 'custom_tool_call_output') &&
          typeof row.payload.call_id === 'string') output = { at, callId: row.payload.call_id };
    }
  }
}

type Cached = { stat: Stats; item: Activity; idleProject?: string };

async function withRollout<T>(home: string, file: string, id: string, visit: (fd: FileHandle, stat: Stats) => Promise<T>) {
  const rel = path.relative(home, file);
  if (!/^sessions[\\/]\d{4}[\\/]\d\d[\\/]\d\d[\\/]rollout-[\w-]+\.jsonl$/.test(rel) ||
      !rel.endsWith('-' + id + '.jsonl') || path.relative(file, await realpath(file))) return;
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await fd.stat();
    if (stat.isFile()) return await visit(fd, stat);
  } finally {
    await fd.close();
  }
}

async function read(fd: FileHandle, stat: Stats, id: string, cwd: string, cached?: Cached,
    tailSize = 512 * 1024, linked = false): Promise<Cached | undefined> {
  const same = cached && cached.stat.dev === stat.dev && cached.stat.ino === stat.ino;
  if (same && cached.stat.size === stat.size && cached.stat.mtimeMs === stat.mtimeMs) return cached;
  const previous = same && cached.stat.size < stat.size ? cached.item : undefined;
  const head = Buffer.alloc(Math.min(stat.size, 256 * 1024));
  const { bytesRead } = await fd.read(head, 0, head.length, 0);
  const end = head.subarray(0, bytesRead).indexOf(10);
  if (end < 0) return;
  const meta = JSON.parse(head.toString('utf8', 0, end));
  if (meta?.type !== 'session_meta' || meta.payload?.id !== id) return;
  const parent = meta.payload.source?.subagent?.thread_spawn?.parent_thread_id;
  const child = typeof parent === 'string' && uuid.test(parent) && parent !== id;
  const root = 'codex-' + key(child ? parent : id);
  const publicId = child ? root + '-' + key(id) : root;
  const start = Math.max(0, stat.size - tailSize);
  const tail = bytesRead === stat.size ? head : Buffer.alloc(stat.size - start);
  const size = tail === head ? bytesRead : (await fd.read(tail, 0, tail.length, start)).bytesRead;
  // Ignore partial records. Only public excerpts and fixed labels enter the snapshot.
  const lines = tail.toString('utf8', 0, size).split('\n').slice(start ? 1 : 0, -1).reverse();
  const { steps, report } = workSteps(lines, linked);
  const signal = latest(lines);
  // A delayed public update must never reactivate a completed or interrupted turn.
  const event = report && (!signal || (signal.live && report.at > signal.at)) ? report : signal;
  if (!event) {
    // A single large tool result can fill the tail. Preserve only the last observed time.
    if (!start || !previous) return;
    return { stat, item: { ...previous, status: '近期活动', detail: 'Codex 桌面 · 暂无新记录', live: false } };
  }
  const turn = turnFolder(lines);
  const project = turn ?? previous?.project ?? (cwd || localPath(meta.payload.cwd));
  // Only a terminal event in a verified Desktop main thread can authorize an idle desk.
  const idleProject = signal?.idle && meta.payload.originator === 'Codex Desktop' && meta.payload.source === 'vscode'
    ? projectKey(turn ?? localPath(meta.payload.cwd)) : undefined;
  return { stat, idleProject, item: {
    id: publicId, root, thread: id, project, provider: 'codex', source: 'codex',
    name: (child ? '子成员' : 'Codex') + ' · ' + publicId.slice(-6),
    detail: 'Codex 桌面 · ' + (event.label ?? event.status),
    status: event.status, at: event.at, live: event.live, steps,
  } };
}

export function createSource(home: string, projects?: ReadonlySet<string>): () => Promise<Activity[]> {
  let cache = new Map<string, Cached>();
  return async () => {
    const next = new Map<string, Cached>();
    const items: Activity[] = [];
    const cutoff = Math.floor((Date.now() - recent) / 1000);
    const selected = new Set(Array.from(projects ?? [], p => projectKey(localPath(p))).filter(Boolean));
    const rows = await candidates(home, selected.size ? 'linked' : 'recent');
    let extras = 0;
    for (const [index, { id, rollout_path, updated_at, cwd }] of rows.entries()) {
      if (typeof updated_at !== 'number' || !Number.isSafeInteger(updated_at)) continue;
      const folder = localPath(cwd);
      const project = projectKey(folder);
      const current = index < recentLimit && updated_at >= cutoff;
      // Filter the index before opening any older rollout, including on cache hits.
      if (!current && (extras >= 8 || !selected.has(project))) continue;
      const file = localPath(rollout_path);
      if (!file || typeof id !== 'string' || !uuid.test(id)) continue;
      // A file may be archived, replaced or mid-write between the query and the read.
      const row = await withRollout(home, file, id, (fd, stat) =>
        read(fd, stat, id, folder, cache.get(file))).catch(() => undefined);
      if (!row) continue;
      const age = Date.now() - row.item.at;
      if (age < 0 || row.item.at <= 0) continue;
      const item = { ...row.item };
      if (selected.has(project) && row.idleProject === project && projectKey(item.project ?? '') === project)
        item.codexIdle = true;
      if (!current || age > recent) {
        if (!item.codexIdle || extras >= 8) continue;
        delete item.steps;
        extras++;
      }
      next.set(file, row);
      if (item.live && age > 90_000) {
        item.live = false;
        item.status = '近期活动';
        item.detail = '上次记录 · ' + item.detail;
      }
      items.push(item);
    }
    cache = next;
    return items;
  };
}

// A board hash only locates the log. Reopen it for the actual child identity and project.
export async function linkedMember(home: string, thread: string, hash: string) {
  if (!uuid.test(thread) || digest(thread) !== hash) return;
  const row = (await candidates(home, 'linked')).find(r => r.id === thread);
  const file = localPath(row?.rollout_path);
  if (!file) return;
  return withRollout(home, file, thread, async (fd, stat) => {
    const entry = await read(fd, stat, thread, localPath(row?.cwd), undefined, 4 * 1024 * 1024, true);
    if (!entry || !entry.item.project || entry.item.id === entry.item.root ||
        entry.item.at <= 0 || entry.item.at > Date.now()) return;
    return entry.item;
  });
}

type Message = Conversation['messages'][number];
const injected = /#\s*AGENTS\.md instructions|#\s*Context from my IDE setup|^\s*Message Type:\s*(?:NEW_TASK|MESSAGE|FINAL_ANSWER)/im;
const wrapper = /<\s*\/?(?:instructions|environment_context|permissions|collaboration_mode|turn_aborted|subagent_notification|user_shell_command|command[-_]\w+|local-command-[\w-]+|system(?:[-_]\w+)?|developer(?:_message)?|multi_agent_\w+|injected_context|tool_result|bash-(?:input|stdout|stderr))\b/i;

function userVisible(p: Record<string, unknown>) {
  return !hidden(p) && !p.recipient && (p.channel == null || p.channel === 'user') &&
    (p.role == null || p.role === 'user') && (p.source == null || p.source === 'user');
}

type Receipts = Map<string, 'pending' | 'shown'>;

function message(line: string, receipts: Receipts): Message | undefined {
  if (!/"type"\s*:\s*"user_message"|"phase"\s*:\s*"(?:commentary|final_answer)"/.test(line) &&
      !(receipts.size && /"type"\s*:\s*"input_text"/.test(line))) return;
  let row;
  try { row = JSON.parse(line); } catch { return; }
  const at = typeof row?.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
  const p = row?.payload;
  if (!p || hidden(row) || hidden(p) || !Number.isFinite(at) || at <= 0 || at > Date.now()) return;
  const user = row.type === 'event_msg' && p.type === 'user_message' && userVisible(p);
  let body = user ? p.message : row.type === 'response_item' ? publicReply(p) : undefined;
  // The desktop queue can omit user_message. Model-facing user records otherwise stay private.
  const input = row.type === 'response_item' && p.type === 'message' && p.role === 'user';
  if (input) {
    if (!receipts.size || !Array.isArray(p.content) || p.content.length !== 1) return;
    const part = p.content[0];
    // Match the native queue limit including a possible relay address.
    if (part?.type !== 'input_text' || typeof part.text !== 'string' || part.text.length > 4000 + 256 ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]/u.test(part.text)) return;
    if ([row, p, part].some(x => !userVisible(x) || x.phase != null || x.private || x.public === false || x.truncated ||
        (x.visibility != null && x.visibility !== 'public'))) return;
    body = part.text;
  }
  if (typeof body !== 'string' || injected.test(body) || wrapper.test(body)) return;
  if (receipts.size && (input || user)) {
    const hash = digest(body);
    // Scan order is reversed. Pair one fallback with its UI event in either order.
    const state = receipts.get(hash);
    if (input) {
      if (state !== 'pending') return;
      receipts.set(hash, 'shown');
    } else {
      receipts.delete(hash);
      if (state === 'shown') return;
    }
  }
  const text = safeMessage(body);
  if (text) return { at, role: user || input ? 'user' : 'assistant', text };
}

export async function conversation(home: string, thread: string, before?: number, linkedHash?: string,
    queued?: ReadonlySet<string>): Promise<Conversation> {
  if (typeof thread !== 'string' || !uuid.test(thread) ||
      (before !== undefined && (!Number.isSafeInteger(before) || before <= 0))) return { messages: [] };
  const linked = linkedHash !== undefined;
  if (linked && linkedHash !== digest(thread)) return { messages: [] };
  const row = (await candidates(home, linked ? 'linked' : 'recent')).find(candidate => candidate.id === thread);
  const file = localPath(row?.rollout_path);
  if (!file) return { messages: [] };
  // Recheck discovery eligibility and read from that same open handle. Never
  // trust a browser-supplied path, an old thread index entry or a stale cursor.
  const result = await withRollout(home, file, thread, async (fd, stat) => {
    if (before !== undefined && before > stat.size) return;
    // A large final tool result can hide the last activity signal from the polling window.
    const cwd = localPath(row?.cwd);
    const check = (size?: number) => read(fd, stat, thread, cwd, undefined, size, linked);
    const current = await check() ?? await check(4 * 1024 * 1024);
    if (!current || current.item.at <= 0 || current.item.at > Date.now() || (!linked && Date.now() - current.item.at > recent)) return;
    const receipts: Receipts = new Map(Array.from(queued ?? [], hash => [hash, 'pending']));
    return conversationPage(fd, before ?? stat.size, line => message(line, receipts));
  }).catch(() => undefined);
  return result ?? { messages: [] };
}
