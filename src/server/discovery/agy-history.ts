import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

export type SearchText = { role: 'user' | 'assistant'; text: string };

// Desktop search stores separate user and agent columns. Offsets are UTF-8 bytes, not JS string indices.
function split(
  out: Map<number, SearchText>,
  role: SearchText['role'],
  body: unknown,
  raw: unknown,
  first: number,
  last: number,
) {
  if (typeof body !== 'string' || typeof raw !== 'string') return false;
  if (!body && !raw) return true;
  const offsets = JSON.parse(raw);
  if (!Array.isArray(offsets) || offsets.length > last - first + 1 || (!offsets.length && body)) return false;
  const bytes = Buffer.from(body);
  let next = bytes.length,
    previous = last + 1;
  for (let i = offsets.length - 1; i >= 0; i--) {
    const entry = offsets[i];
    if (!Array.isArray(entry) || entry.length !== 2) return false;
    const [step, start] = entry;
    if (
      !Number.isSafeInteger(step) ||
      step < first ||
      step >= previous ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      start > next ||
      (i === 0 ? start !== 0 : bytes[start - 1] !== 10) ||
      out.has(step)
    )
      return false;
    const text = bytes.toString('utf8', start, next).trim();
    if (text) out.set(step, { role, text });
    previous = step;
    next = start;
  }
  return true;
}

async function openIndex(dir: string) {
  const file = path.join(dir, 'conversation_summaries.db');
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024 * 1024 || path.relative(file, await realpath(file)))
    return;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export async function availableMembers(dir: string, rows: { thread: string; parent: string }[]) {
  const allowed = new Set<string>();
  if (!rows.length) return allowed;
  const db = await openIndex(dir);
  if (!db) return allowed;
  try {
    const query = db.prepare(
      'SELECT killed FROM conversation_summaries WHERE conversation_id=? AND parent_conversation_id=?',
    );
    for (const row of rows) if (query.get(row.thread, row.parent)?.killed === 0) allowed.add(row.thread);
    return allowed;
  } finally {
    db.close();
  }
}

// An index hit alone never grants access. The transcript must independently match
// the step, role and entire visible text.
export async function desktopText(dir: string, id: string) {
  const db = await openIndex(dir);
  if (!db) return;
  try {
    const stmt = db.prepare(
      'SELECT chunk_index,chunk_first_step,chunk_last_step,' +
        'cast(user_step_byte_offsets AS TEXT) AS users,cast(agent_step_byte_offsets AS TEXT) AS agents,user_body,agent_body ' +
        'FROM conversations_fts WHERE conversation_id=? AND archived=0 AND chunk_index>=0 LIMIT 513',
    );
    const out = new Map<number, SearchText>();
    let budget = 8 * 1024 * 1024;
    const chunks = new Map<number, number>();
    for (const row of stmt.iterate(id)) {
      const first = row.chunk_first_step,
        last = row.chunk_last_step;
      if (
        typeof first !== 'number' ||
        typeof last !== 'number' ||
        !Number.isSafeInteger(first) ||
        !Number.isSafeInteger(last) ||
        first < 0 ||
        last < first ||
        last - first > 50000 ||
        chunks.has(first) ||
        chunks.size >= 512
      )
        return;
      for (const part of [row.users, row.agents, row.user_body, row.agent_body]) {
        if (typeof part !== 'string' || (budget -= Buffer.byteLength(part)) < 0) return;
      }
      if (
        !split(out, 'user', row.user_body, row.users, first, last) ||
        !split(out, 'assistant', row.agent_body, row.agents, first, last)
      )
        return;
      chunks.set(first, last);
    }
    let end = -1;
    for (const first of [...chunks.keys()].sort((a, b) => a - b)) {
      if (first !== end + 1) return;
      end = chunks.get(first)!;
    }
    if (out.size) return out;
  } finally {
    db.close();
  }
}
