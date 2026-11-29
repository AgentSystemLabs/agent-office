import { createDecipheriv } from 'node:crypto';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { tellDesk, withOffice } from './office.mjs';
import { postSchedule } from './post-package.mjs';
import { MarketingError } from './poke-config.mjs';

export function decodeReply(frame, key, now = Date.now()) {
  if (frame.event !== 'message' || typeof frame.id !== 'string' || !frame.id || typeof frame.message !== 'string') return null;
  try {
    const raw = Buffer.from(frame.message, 'base64');
    if (raw.length < 28 || raw.length > 16_384) return null;
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(-16));
    const reply = JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString('utf8'));
    const time = reply.ts < 1e12 ? reply.ts * 1000 : reply.ts;
    if (typeof reply.ts !== 'number' || !Number.isFinite(time) || time < now - 43_200_000 || time > now + 60_000) return null;
    if (typeof reply.text !== 'string' || !reply.text.trim()) return null;
    if (reply.kind === 'desk' && reply.deskId === 'desk-10') return { prompt: reply.text.trim().slice(0, 12_000) };
    if (reply.kind === 'chat' || reply.kind === undefined) {
      return { chat: `Poke: ${reply.text.trim().replace(/^poke:\s*/i, '')}`.slice(0, 500) };
    }
  } catch {
    // An unauthenticated message on the topic cannot act as Poke.
  }
  return null;
}

export async function pollReplies({ config, since, queue, onFrame }) {
  const url = new URL(`https://ntfy.sh/${config.replyTopic}/json`);
  url.searchParams.set('poll', '1');
  url.searchParams.set('since', since || '10m');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new MarketingError(`Poke reply stream returned HTTP ${response.status}.`);
  for (const line of (await response.text()).split('\n')) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    const reply = decodeReply(frame, config.replyKey);
    if (!reply || frame.id === since) continue;
    await handleReply(reply, queue);
    await onFrame(frame.id);
  }
}

async function handleReply({ chat, prompt }, queue) {
  const returned = /^Poke: trả bài ([^\s:]+):\s*(.+)$/isu.exec(chat ?? '');
  if (returned) {
    const [, postId, reason] = returned;
    try {
      postSchedule(postId);
      await access(path.join(queue, postId, 'sent.json'));
      prompt = `Poke trả bài ${postId}. Kiểm tra lý do dưới đây, sửa bài ở thư mục tương ứng rồi gửi lại bằng quy trình của Phòng Marketing.\nLý do: ${reason}`;
    } catch {
      // Unknown post IDs are displayed in chat and do not dispatch work.
    }
  }
  await withOffice(async (office) => {
    if (chat && !office.view.chat.some((line) => line.name === 'Poke' && line.text === chat)) await office.chat(chat);
    if (prompt) await tellDesk(office, 'desk-10', prompt);
  }, { name: 'Poke' });
}
