import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Activity, Conversation, WorkStep } from '../../shared/m1.js';
import { safeDetail, safeMessage } from '../m1/detail.js';
import { conversationPage } from './conversation.js';
import { availableMembers, desktopText, type SearchText } from './agy-history.js';
import { boardCursor, memberBoard, memberPage } from './agy-visible.js';

const recent = 300_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const key = (id: string) => 'agy-' + createHash('sha256').update(id).digest('hex').slice(0, 24);
type Value = number | Buffer;

// Desktop stores its index separately from CLI history. Read protobuf fields by
// number, never decoding titles, prompts, or the underlying conversation databases.
function* fields(buf: Buffer): Generator<[number, Value]> {
  let i = 0;
  function uint() {
    let value = 0;
    for (let shift = 0; shift <= 63 && i < buf.length; shift += 7) {
      const b = buf[i++];
      value += (b & 127) * 2 ** shift;
      if (b < 128) return value;
    }
    throw Error('Antigravity 索引不完整');
  }
  while (i < buf.length) {
    const tag = uint();
    if (tag < 8 || tag > 0xffffffff) throw Error('Antigravity 索引格式不支持');
    const field = tag >>> 3, wire = tag & 7;
    if (wire === 0) {
      yield [field, uint()];
      continue;
    }
    const size = wire === 2 ? uint() : wire === 1 ? 8 : wire === 5 ? 4 : -1;
    if (size < 0 || i + size > buf.length) throw Error('Antigravity 索引格式不支持');
    if (wire === 2) yield [field, buf.subarray(i, i + size)];
    i += size;
  }
}

const message = (value: Value) => Buffer.isBuffer(value) ? Object.fromEntries(fields(value)) : {};
const string = (value: Value) => Buffer.isBuffer(value) ? value.toString() : '';

function project(uri: string) {
  if (!uri.startsWith('file:///')) return '';
  try {
    const folder = fileURLToPath(uri);
    if (/^[\\/]{2}|[\x00-\x1f]/.test(folder) ||
        (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(folder))) return '';
    return path.normalize(folder);
  } catch { return ''; }
}

function folderKey(folder: string) {
  if (process.platform === 'win32') return /^[a-z]:[\\/]/i.test(folder) ? path.resolve(folder).toLowerCase() : '';
  return path.isAbsolute(folder) ? path.resolve(folder) : '';
}

function summaries(buf: Buffer, projects?: ReadonlySet<string>) {
  const rows = [];
  const now = Date.now();
  const roots = new Set(Array.from(projects ?? [], folderKey).filter(Boolean));
  for (const [tag, value] of fields(buf)) {
    if (tag !== 1) continue;
    const entry = message(value),
      thread = string(entry[1]);
    if (!uuid.test(thread) || !Buffer.isBuffer(entry[2])) continue;
    const row = message(entry[2]),
      time = message(row[3]),
      nanos = time[2] ?? 0;
    if (typeof time[1] !== 'number' || typeof nanos !== 'number' || nanos >= 1e9) continue;
    const at = time[1] * 1000 + Math.floor(nanos / 1e6);
    const idle = now - at > recent;
    if (!(at > 0 && at <= now) || (row[5] !== 1 && row[5] !== 2) || (idle && (!roots.size || row[5] !== 1))) continue;

    let workspaces = 0;
    for (const [field] of fields(entry[2])) if (field === 9) workspaces++;
    const folder = workspaces === 1 ? project(string(message(row[9])[1])) : '';
    if (idle && (!folder || !roots.has(folderKey(folder)))) continue;

    // Desktop summary: workspace URI (9.1), parent/root IDs (17.5/6) and agent (17.8).
    const meta = message(row[17]),
      parent = string(meta[5]),
      root = string(meta[6]);
    if (!uuid.test(root) || (root !== thread && (!uuid.test(parent) || parent === thread))) continue;
    const agent = message(meta[8]);
    const swarm = root !== thread && string(agent[1]) === 'worker' && string(agent[2]).startsWith('Swarm Worker (');
    const label = root === thread ? 'Antigravity' : swarm ? 'Swarm 子成员' : '子成员';
    rows.push({
      thread,
      parent,
      root: key(root),
      id: key(thread),
      at,
      active: row[5] === 2,
      idle,
      label,
      project: folder,
    });
  }
  const families = new Map<string, Set<string>>();
  return rows
    .sort((a, b) => b.at - a.at)
    .filter((row) => {
      if (!row.idle) return true;
      const folder = folderKey(row.project),
        groups = families.get(folder) ?? new Set<string>();
      if (groups.size >= 8 && !groups.has(row.root)) return false;
      groups.add(row.root);
      families.set(folder, groups);
      return true;
    })
    .slice(0, 128);
}

function tool(name: unknown) {
  switch (name) {
    case 'run_command': return '终端';
    case 'read_file': return '读取文件';
    case 'edit_file': return '编辑文件';
    case 'write_file': return '写入文件';
    case 'search_web': return '联网搜索';
    case 'swarm': return '组织 Swarm 协作';
    case 'swarm_wait': return '等待 Swarm 消息';
    case 'post_message': case 'send_message': return '发送协作消息';
    case 'invoke_subagent': return '启动子成员';
    case 'manage_task': return '管理后台任务';
    case 'call_mcp_tool': return 'MCP';
    default: return '其他工具';
  }
}

function commandCategory(value: unknown) {
  if (typeof value !== 'string') return;
  const cmd = value.trimStart();
  if (/^(?:(?:npm|pnpm|yarn) (?:run )?test|node --test|pytest|mvn test)\b/i.test(cmd)) return '运行测试';
  if (/^(?:(?:npm|pnpm|yarn) (?:run )?typecheck|tsc --noEmit)\b/i.test(cmd)) return '检查类型';
  if (/^(?:npm|pnpm|yarn) (?:run )?build\b/i.test(cmd)) return '构建项目';
  if (/^git (?:diff|status|show|log)\b/i.test(cmd)) return '检查 Git 变更';
  if (/^(?:rg|grep|Select-String)\s/i.test(cmd)) return '搜索文件内容';
}

function parse(line?: string) {
  try { return JSON.parse(line ?? ''); } catch { return; }
}

function workSteps(lines: string[], now: number) {
  const steps: WorkStep[] = [];
  for (let i = lines.length - 2; i >= 0 && steps.length < 12; i--) {
    const event = parse(lines[i]);
    if (event?.type === 'USER_INPUT') break;
    if (typeof event?.created_at !== 'string' || !['GENERIC', 'PLANNER_RESPONSE'].includes(event.type)) continue;
    const at = Date.parse(event.created_at);
    if (!(at <= now && now - at <= recent)) continue;
    function add(kind: WorkStep['kind'], value: string) {
      const text = safeDetail(value);
      if (text) steps.push({ at, kind, text });
    }
    if (event.status === 'ERROR' || event.status === 'CANCELED') {
      add('result', event.status === 'ERROR' ? '执行出错' : '已中断');
    } else if (event.type === 'GENERIC' && event.status === 'DONE') {
      const code = event.exit_code;
      add('result', !Number.isSafeInteger(code) ? '工具已返回' :
        code === 0 ? '命令执行成功' : '命令失败，退出码 ' + code);
    } else if (event.type === 'PLANNER_RESPONSE' && ['DONE', 'RUNNING'].includes(event.status)
        && (!event.source || event.source === 'MODEL') && Array.isArray(event.tool_calls)) {
      // Only structured tool metadata. The transcript has no public-reply marker.
      for (const call of event.tool_calls) {
        if (steps.length >= 12) break;
        if (typeof call?.name !== 'string') continue;
        const label = tool(call.name);
        if (['read_file', 'write_file', 'edit_file'].includes(call.name) && typeof call.args?.Path === 'string') {
          const base = path.win32.basename(call.args.Path);
          if (/^[\p{L}\p{N}_][\p{L}\p{N}_.() -]{0,95}\.[a-z0-9]{1,16}$/iu.test(base)) {
            add('file', label + ' · ' + base);
            continue;
          }
        }
        add('tool', call.name === 'run_command' ? commandCategory(call.args?.CommandLine) ?? label : label);
      }
    }
  }
  return steps.sort((a, b) => b.at - a.at);
}

async function withFile<T>(file: string, consume: (fd: FileHandle) => Promise<T>) {
  if (path.relative(file, await realpath(file))) return;
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    return await consume(fd);
  } finally {
    await fd.close();
  }
}

async function read(fd: FileHandle, size: number, tail = false) {
  const stat = await fd.stat();
  if (!stat.isFile() || stat.nlink !== 1) return;
  if (!tail && stat.size > size) throw Error('Antigravity 索引过大');
  const buf = Buffer.alloc(Math.min(stat.size, size));
  const start = stat.size - buf.length;
  const { bytesRead } = await fd.read(buf, 0, buf.length, start);
  if (bytesRead !== buf.length) throw Error('Antigravity 索引正在更新');
  return { buf, start, stat };
}

const readIndex = (file: string) => withFile(file, fd => read(fd, 8 * 1024 * 1024));

function transcript(brain: string, thread: string) {
  return path.join(brain, thread, '.system_generated', 'logs', 'transcript.jsonl');
}

export function officeReplySuffix(tag: string) {
  return '\n\n[办公室回信] 仅将面向用户的公开最终答复写在以下标签内，替换“正文”，不要输出其他内容、标签外空白或思考过程。正文请用纯文本，避免尖括号。\n' +
    '<office-reply id="' + tag + '">正文</office-reply>';
}

function publicMessage(
  line: string,
  receipts?: ReadonlySet<string>,
  indexed?: Map<number, SearchText>,
): Conversation['messages'][number] | undefined {
  const event = parse(line);
  if (
    event?.status !== 'DONE' ||
    event.truncated_fields ||
    event.truncated ||
    event.hidden ||
    event.internal ||
    event.synthetic ||
    event.visible === false ||
    event.public === false ||
    event.private ||
    (event.visibility != null && event.visibility !== 'public') ||
    event.recipient ||
    typeof event.content !== 'string' ||
    typeof event.created_at !== 'string'
  )
    return;
  const at = Date.parse(event.created_at);
  if (!(at > 0 && at <= Date.now())) return;
  const reply = event.type === 'PLANNER_RESPONSE';
  const published = indexed?.get(event.step_index);
  let body: string;
  if (reply) {
    if (
      event.source !== 'MODEL' ||
      event.is_complete_response === false ||
      (event.role != null && event.role !== 'assistant') ||
      (event.channel != null && event.channel !== 'final') ||
      (event.phase != null && event.phase !== 'final_answer') ||
      (event.target != null && event.target !== 'TARGET_USER')
    )
      return;
    const match = /^<office-reply id="([a-f0-9-]{36})">([^<>]+)<\/office-reply>$/.exec(event.content);
    // An unmarked response is visible only when the desktop independently published
    // the exact same text for this step. Never infer visibility from planner status.
    if (published?.role === 'assistant' && published.text === event.content.trim()) {
      body = match && uuid.test(match[1]) ? match[2] : published.text;
    } else {
      if (event.tool_calls || !match || !uuid.test(match[1]) || !receipts?.has(match[1])) return;
      body = match[2];
    }
  } else {
    if (
      event.type !== 'USER_INPUT' ||
      event.source !== 'USER_EXPLICIT' ||
      event.thinking ||
      event.tool_calls ||
      (event.channel != null && event.channel !== 'user') ||
      (event.role != null && event.role !== 'user')
    )
      return;
    const request = /^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(event.content);
    body = request?.[1].trimEnd() ?? event.content;
    if (body.endsWith('</office-reply>')) {
      const id = /<office-reply id="([a-f0-9-]{36})">正文<\/office-reply>$/.exec(body)?.[1];
      if (id && (receipts?.has(id) || (published?.role === 'user' && published.text === body.trim()))) {
        const suffix = officeReplySuffix(id);
        if (uuid.test(id) && body.endsWith(suffix)) {
          body = body.slice(0, -suffix.length);
        }
      }
    }
  }
  if (
    /#\s*(?:AGENTS\.md instructions|Context from my IDE setup)|^Message Type:\s*(?:MESSAGE|NEW_TASK|FINAL_ANSWER)/im.test(
      body,
    ) ||
    /<\s*\/?(?:USER_REQUEST|ADDITIONAL_METADATA|SYSTEM\w*|(?:\w+_)?CONTEXT|USER_INFO|TOOL_\w+|(?:\w+_)?INSTRUCTIONS|DEVELOPER\w*)\b/i.test(
      body,
    )
  )
    return;
  const text = safeMessage(body);
  if (text) return { at, role: reply ? 'assistant' : 'user', text };
}

// A cursor must never be reused against a different file when desktop logs rotate.
const fullCursor = 2 ** 48;
export async function conversation(
  home: string,
  thread: string,
  before?: number,
  opts?: { projects?: ReadonlySet<string>; receipts?: ReadonlySet<string> },
): Promise<Conversation> {
  if (
    typeof thread !== 'string' ||
    !uuid.test(thread) ||
    (before !== undefined && (!Number.isSafeInteger(before) || before <= 0))
  )
    return { messages: [] };
  const dir = path.join(home, 'antigravity');
  const index = await readIndex(path.join(dir, 'agyhub_summaries_proto.pb')).catch(() => undefined);
  const row = index && summaries(index.buf, opts?.projects).find((row) => row.thread === thread);
  if (!row) return { messages: [] };
  const brain = await realpath(path.join(dir, 'brain')).catch(() => '');
  if (!brain || /^[\\/]{2}/.test(brain)) return { messages: [] };
  const file = transcript(brain, thread);
  const indexed = await desktopText(dir, thread).catch(() => undefined);
  const board = row.label === 'Swarm 子成员' && key(row.parent) === row.root &&
    (before === undefined || before >= boardCursor)
    ? await memberBoard(brain, row.parent, thread, readIndex).catch(() => undefined)
    : undefined;
  if (before !== undefined && before >= boardCursor && !board) return { messages: [] };
  const pageFrom = (full: boolean) =>
    withFile(full ? path.join(path.dirname(file), 'transcript_full.jsonl') : file, async (fd) => {
      const current = (await latest(fd, row)) ?? (await latest(fd, row, undefined, 4 * 1024 * 1024));
      if (!current || current.evidence.size >= fullCursor) return;
      if (full && board && current.evidence.size <= 16 * 1024 * 1024) {
        const data = await read(fd, 16 * 1024 * 1024);
        if (data) {
          const combined = memberPage(board, data.buf, before, line => publicMessage(line, opts?.receipts, indexed));
          if (combined) return combined;
        }
      }
      const end = before === undefined ? current.evidence.size : before - (full ? fullCursor : 0);
      if (end <= 0 || end > current.evidence.size) return;
      const page = await conversationPage(fd, end, (line) => publicMessage(line, opts?.receipts, indexed));
      if (full && page.before) page.before += fullCursor;
      page.history = full && indexed ? 'desktop' : 'partial';
      return page;
    }).catch(() => undefined);
  if (before === undefined || before >= fullCursor) {
    const page = await pageFrom(true);
    if (page) return page;
    if (before !== undefined) return { messages: [] };
  }
  return (await pageFrom(false)) ?? { messages: [] };
}

type Evidence = { identity: string; size: number; at: number };

async function latest(fd: FileHandle, { active, idle }: { active: boolean; idle: boolean },
  last?: Evidence, tailSize = 128 * 1024) {
  const tail = await read(fd, tailSize, true);
  if (!tail) return;
  const { buf, start, stat } = tail;
  const identity = [stat.dev, stat.ino, stat.birthtimeMs].join('-');
  // A large append can push every complete line out of the tail. Never advance
  // the timestamp or claim live activity based solely on file growth.
  if (start && buf.indexOf(10) === buf.lastIndexOf(10)) {
    const now = Date.now();
    if (!idle && last?.identity === identity && stat.size > last.size && last.at <= now && now - last.at <= recent)
      return { evidence: last, at: last.at, status: '近期活动', live: false };
    return;
  }
  const lines = buf.toString('utf8', start ? buf.indexOf(10) + 1 : 0).split('\n');
  // Ignore the incomplete final line.
  const event = parse(lines.at(-2));
  if (typeof event?.created_at !== 'string' ||
      !['USER_INPUT', 'PLANNER_RESPONSE', 'GENERIC', 'SYSTEM_MESSAGE', 'CHECKPOINT'].includes(event.type)) return;
  const at = Date.parse(event.created_at);
  const now = Date.now(), age = now - at;
  if (!(at > 0 && age >= 0) || (!idle && age > recent)) return;
  const evidence = { identity, size: stat.size, at };
  if (idle) return event.status === 'DONE' ? { evidence, at, status: '空闲', live: false } : undefined;
  const steps = workSteps(lines, now);
  if (event.status === 'CANCELED') return { evidence, at, steps, status: '已中断', live: false };
  if (event.status === 'ERROR') return { evidence, at, steps, status: '执行出错', live: false };
  if (event.status !== 'DONE' && event.status !== 'RUNNING') return;
  const live = active && age <= 90_000;
  const previous = event.type === 'GENERIC' ? parse(lines.at(-3)) : event;
  const call = previous?.type === 'PLANNER_RESPONSE' && previous.tool_calls?.[0];
  const result = event.type === 'GENERIC' && event.status === 'DONE';
  const status = !live ? '近期活动' : !call ? '处理中' : result ? '工具返回' : '执行工具';
  return { evidence, at, steps, status, live, category: call ? tool(call.name) : undefined };
}

export function createSource(home: string, projects?: ReadonlySet<string>): () => Promise<Activity[]> {
  const dir = path.join(home, 'antigravity');
  const index = path.join(dir, 'agyhub_summaries_proto.pb');
  let stamp = '',
    expires = 0,
    rows: ReturnType<typeof summaries> = [];
  let cache = new Map<string, Evidence>();
  return async () => {
    const previous = cache;
    cache = new Map();
    const stat = await lstat(index).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!stat?.isFile()) return [];
    const current = JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, ...(projects ?? [])]);
    if (stamp !== current || Date.now() > expires) {
      const data = await readIndex(index);
      if (!data) return [];
      rows = summaries(data.buf, projects);
      expires = Math.min(...rows.filter((row) => !row.idle).map((row) => row.at + recent));
      stamp = current;
    }
    const items: Activity[] = [];
    if (!rows.length) return items;
    // The desktop app can relocate the entire brain directory via a local junction.
    // Reject individual session redirects below that root in withFile().
    const brain = await realpath(path.join(dir, 'brain'));
    if (/^[\\/]{2}/.test(brain)) return items;
    const allowed = await availableMembers(
      dir,
      rows.filter((row) => row.id !== row.root),
    ).catch(() => undefined);
    for (const { at, active, idle, label, parent: _, ...row } of rows) {
      if (idle && row.id !== row.root && allowed && !allowed.has(row.thread)) continue;
      const event = await withFile(transcript(brain, row.thread), (fd) =>
        latest(fd, { active, idle }, previous.get(row.thread)),
      ).catch(() => undefined);
      if (!event) continue;
      const { evidence, category, ...activity } = event;
      cache.set(row.thread, evidence);
      const blocked =
        row.id !== row.root && !allowed?.has(row.thread) ? '只读 · 子成员已结束或无法复核父会话' : undefined;
      items.push({
        ...row,
        ...activity,
        provider: 'agy',
        source: 'agy',
        blocked,
        name: label + ' · ' + row.id.slice(-6),
        detail: 'Antigravity 桌面 · ' + (category ?? activity.status),
      });
    }
    return items;
  };
}
