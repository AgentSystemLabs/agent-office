import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Activity, Conversation, WorkStep } from '../../shared/m1.js';
import { safeDetail, safeMessage } from '../m1/detail.js';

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

function summaries(buf: Buffer) {
  const rows = [];
  const now = Date.now();
  for (const [tag, value] of fields(buf)) {
    if (tag !== 1) continue;
    const entry = message(value), thread = string(entry[1]);
    if (!uuid.test(thread) || !Buffer.isBuffer(entry[2])) continue;
    const row = message(entry[2]), time = message(row[3]), nanos = time[2] ?? 0;
    if (typeof time[1] !== 'number' || typeof nanos !== 'number' || nanos >= 1e9) continue;
    const at = time[1] * 1000 + Math.floor(nanos / 1e6);
    if (!(at <= now && now - at <= recent) || (row[5] !== 1 && row[5] !== 2)) continue;

    // Desktop summary: workspace URI (9.1), parent/root IDs (17.5/6) and agent (17.8).
    const meta = message(row[17]), parent = string(meta[5]), root = string(meta[6]);
    if (!uuid.test(root) || (root !== thread && (!uuid.test(parent) || parent === thread))) continue;
    const agent = message(meta[8]);
    const swarm = root !== thread && string(agent[1]) === 'worker' && string(agent[2]).startsWith('Swarm Worker (');
    const label = root === thread ? 'Antigravity' : swarm ? 'Swarm 子成员' : '子成员';
    let workspaces = 0;
    for (const [field] of fields(entry[2])) if (field === 9) workspaces++;
    const folder = workspaces === 1 ? project(string(message(row[9])[1])) : '';
    rows.push({ thread, root: key(root), id: key(thread), at, active: row[5] === 2, label, project: folder });
  }
  return rows.sort((a, b) => b.at - a.at).slice(0, 128);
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

async function read(fd: FileHandle, size: number, tail = false, before?: number) {
  const stat = await fd.stat();
  if (!stat.isFile() || stat.nlink !== 1) return;
  if (!tail && stat.size > size) throw Error('Antigravity 索引过大');
  const end = before ?? stat.size;
  if (end > stat.size) return;
  const buf = Buffer.alloc(Math.min(end, size));
  const start = end - buf.length;
  const { bytesRead } = await fd.read(buf, 0, buf.length, start);
  if (bytesRead !== buf.length) throw Error('Antigravity 索引正在更新');
  return { buf, start, stat };
}

const readIndex = (file: string) => withFile(file, fd => read(fd, 8 * 1024 * 1024));

function transcript(brain: string, thread: string) {
  return path.join(brain, thread, '.system_generated', 'logs', 'transcript.jsonl');
}

function explicitInput(line: string) {
  const event = parse(line);
  // PLANNER_RESPONSE also represents internal planning. No public-reply marker is available.
  if (event?.type !== 'USER_INPUT' || event.source !== 'USER_EXPLICIT' || event.status !== 'DONE' ||
      event.hidden || event.internal || event.synthetic || event.visible === false ||
      event.recipient || (event.channel != null && event.channel !== 'user') ||
      (event.role != null && event.role !== 'user') || event.truncated_fields ||
      typeof event.content !== 'string' || typeof event.created_at !== 'string' || event.tool_calls || event.thinking) return;
  const at = Date.parse(event.created_at);
  if (!(at > 0 && at <= Date.now())) return;
  const request = /^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(event.content);
  const body = request?.[1] ?? event.content;
  if (/#\s*(?:AGENTS\.md instructions|Context from my IDE setup)|^Message Type:\s*(?:MESSAGE|NEW_TASK|FINAL_ANSWER)/im.test(body) ||
      /<\s*\/?(?:USER_REQUEST|ADDITIONAL_METADATA|SYSTEM\w*|(?:\w+_)?CONTEXT|USER_INFO|TOOL_\w+|(?:\w+_)?INSTRUCTIONS|DEVELOPER\w*)\b/i.test(body)) return;
  const text = safeMessage(body);
  if (text) return { at, role: 'user' as const, text };
}

export async function conversation(home: string, thread: string, before?: number): Promise<Conversation> {
  if (typeof thread !== 'string' || !uuid.test(thread) ||
      (before !== undefined && (!Number.isSafeInteger(before) || before <= 0))) return { messages: [] };
  const dir = path.join(home, 'antigravity');
  const index = await readIndex(path.join(dir, 'agyhub_summaries_proto.pb')).catch(() => undefined);
  if (!index || !summaries(index.buf).some(row => row.thread === thread)) return { messages: [] };
  const brain = await realpath(path.join(dir, 'brain')).catch(() => '');
  if (!brain || /^[\\/]{2}/.test(brain)) return { messages: [] };
  // Recheck the latest activity and read the page from the very same file.
  const page = await withFile(transcript(brain, thread), async fd => {
    if (!await latest(fd, false)) return;
    return read(fd, 512 * 1024, true, before);
  }).catch(() => undefined);
  if (!page) return { messages: [] };
  const messages: Conversation['messages'] = [];
  const { buf, start } = page;
  // Walk complete JSONL records backwards. The next offset excludes every record already returned.
  let end = buf.lastIndexOf(10), length = 0;
  while (end >= 0 && messages.length < 40 && length < 64 * 1024) {
    const previous = end ? buf.lastIndexOf(10, end - 1) : -1;
    if (previous < 0 && start) break;
    const item = explicitInput(buf.toString('utf8', previous + 1, end));
    if (item) {
      messages.push(item);
      length += item.text.length;
    }
    end = previous;
  }
  // One oversized record may occupy the whole window. Skip its fragment and still advance.
  const next = start + (end + 1 === buf.length ? 0 : end + 1);
  messages.reverse().sort((a, b) => a.at - b.at);
  return next ? { messages, before: next } : { messages };
}

type Evidence = { identity: string; size: number; at: number };

async function latest(fd: FileHandle, active: boolean, last?: Evidence) {
  const tail = await read(fd, 128 * 1024, true);
  if (!tail) return;
  const { buf, start, stat } = tail;
  const identity = [stat.dev, stat.ino, stat.birthtimeMs].join('-');
  // A large append can push every complete line out of the tail. Never advance
  // the timestamp or claim live activity based solely on file growth.
  if (start && buf.indexOf(10) === buf.lastIndexOf(10)) {
    const now = Date.now();
    if (last?.identity === identity && stat.size > last.size && last.at <= now && now - last.at <= recent)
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
  if (!(age >= 0 && age <= recent)) return;
  const evidence = { identity, size: stat.size, at };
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

export function createSource(home: string): () => Promise<Activity[]> {
  const dir = path.join(home, 'antigravity');
  const index = path.join(dir, 'agyhub_summaries_proto.pb');
  let stamp = '', rows: ReturnType<typeof summaries> = [];
  let cache = new Map<string, Evidence>();
  return async () => {
    const previous = cache;
    cache = new Map();
    const stat = await lstat(index).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (!stat?.isFile()) return [];
    const current = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join('-');
    if (stamp !== current) {
      const data = await readIndex(index);
      if (!data) return [];
      rows = summaries(data.buf);
      stamp = current;
    }
    const items: Activity[] = [];
    if (!rows.length || Date.now() - rows[0].at > recent) return items;
    // The desktop app can relocate the entire brain directory via a local junction.
    // Reject individual session redirects below that root in withFile().
    const brain = await realpath(path.join(dir, 'brain'));
    if (/^[\\/]{2}/.test(brain)) return items;
    for (const { at, active, label, ...row } of rows) {
      if (Date.now() - at > recent) break;
      const event = await withFile(transcript(brain, row.thread), fd =>
        latest(fd, active, previous.get(row.thread))).catch(() => undefined);
      if (!event) continue;
      const { evidence, category, ...activity } = event;
      cache.set(row.thread, evidence);
      items.push({ ...row, ...activity, provider: 'agy', source: 'agy',
        name: label + ' · ' + row.id.slice(-6), detail: 'Antigravity 桌面 · ' + (category ?? activity.status) });
    }
    return items;
  };
}
