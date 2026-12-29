import path from 'node:path';
import type { Conversation } from '../../shared/m1.js';
import { safeMessage } from '../m1/detail.js';

type Message = Conversation['messages'][number];
type Read = (file: string) => Promise<{ buf: Buffer } | undefined>;
type Post = { seq: number; agent: string; text: string; time: string; kind?: string };
const fields = new Set(['seq', 'agent', 'time', 'text', 'kind', 'request_id']);

// A tool request is not a publication. Match the worker's own posts against the
// team's published board and include only messages explicitly addressed to it.
export async function memberBoard(brain: string, parent: string, thread: string, read: Read) {
  const dir = path.join(brain, parent, '.system_generated', 'swarm');
  const load = async (name: string) => (await read(path.join(dir, name)))?.buf.toString('utf8');
  if (JSON.parse((await load('swarm.json')) ?? 'null')?.swarm_id !== parent) return;
  const members = JSON.parse((await load('members.json')) ?? 'null')?.members;
  if (members?.coordinator?.conversation_id !== parent) return;
  const keys = Object.keys(members).filter((k) => members[k]?.conversation_id === thread);
  if (keys.length !== 1 || !/^[\w.-]{1,80}$/.test(keys[0])) return;
  const name = keys[0];
  const board = await load('board.jsonl');
  if (!board) return;
  const rows: Post[] = [];
  const addressed = new RegExp('^@' + name.replaceAll('.', '\\.') + '(?=$|[\\s:：,，])');
  let seq = 0;
  for (const line of board.split('\n').slice(0, -1)) {
    if (!line.trim()) continue;
    const post: Post = JSON.parse(line);
    if (!Number.isSafeInteger(post.seq) || post.seq <= seq) return;
    seq = post.seq;
    if (
      !Object.keys(post).every((k) => fields.has(k)) ||
      (post.kind !== undefined && post.kind !== 'brief') ||
      typeof post.agent !== 'string' ||
      !Object.hasOwn(members, post.agent) ||
      typeof post.text !== 'string' ||
      typeof post.time !== 'string' ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(post.time)
    )
      continue;
    if (post.agent === name || addressed.test(post.text)) rows.push(post);
  }
  if (rows.length) return { name, rows };
}

// Separate cursors prevent a board disappearing mid-read from turning a row number into a byte offset.
export const boardCursor = 2 ** 50;
export function memberPage(
  board: NonNullable<Awaited<ReturnType<typeof memberBoard>>>,
  transcript: Buffer,
  before: number | undefined,
  parse: (line: string) => Message | undefined,
): Conversation | undefined {
  const messages: Message[] = [];
  const posted = new Map<string, number>();
  for (const line of transcript.toString('utf8').split('\n').slice(0, -1)) {
    const msg = parse(line);
    if (msg) messages.push(msg);
    if (!line.includes('"post_message"')) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      event?.type !== 'PLANNER_RESPONSE' ||
      event.source !== 'MODEL' ||
      event.status !== 'DONE' ||
      event.truncated_fields ||
      event.truncated ||
      event.private ||
      event.hidden ||
      event.internal ||
      event.synthetic ||
      event.visible === false ||
      event.public === false ||
      event.recipient ||
      (event.visibility != null && event.visibility !== 'public') ||
      !Array.isArray(event.tool_calls)
    )
      continue;
    for (const t of event.tool_calls) {
      const text = t?.args?.text;
      if (t?.name === 'post_message' && typeof text === 'string') posted.set(text, (posted.get(text) ?? 0) + 1);
    }
  }
  const start = messages.length;
  for (const row of board.rows) {
    const own = row.agent === board.name;
    if (own) {
      const n = posted.get(row.text);
      if (!n) continue;
      posted.set(row.text, n - 1);
    }
    const at = Date.parse(row.time.replace(' ', 'T'));
    if (!(at > 0 && at <= Date.now())) continue;
    const text = safeMessage(row.text);
    if (text) messages.push({ at, role: own ? 'assistant' : 'user', board: own ? 'member' : 'mention', text });
  }
  if (messages.length === start) return;
  messages.sort((a, b) => a.at - b.at);
  const end = before === undefined ? messages.length : before - boardCursor;
  if (end <= 0 || end > messages.length) return;
  let from = end,
    size = 0;
  while (from && end - from < 40) {
    const length = messages[from - 1].text.length;
    if (size && size + length > 65536) break;
    size += length;
    from--;
  }
  return { history: 'swarm', messages: messages.slice(from, end), before: from ? boardCursor + from : undefined };
}
