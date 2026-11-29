import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MarketingError } from './poke-config.mjs';

const POST_ID = /^(\d{4}-\d{2}-\d{2})-([01]\d|2[0-3])([0-5]\d)-(tin|preorder|meme)$/;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const sha256 = (content) => createHash('sha256').update(content).digest('hex');

export function postSchedule(postId) {
  const match = POST_ID.exec(postId);
  if (!match) throw new MarketingError('Use YYYY-MM-DD-HHMM-tin, -preorder or -meme for the post folder.');
  const [, day, hour, minute, kind] = match;
  const check = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(check.getTime()) || !check.toISOString().startsWith(day)) {
    throw new MarketingError('The post folder has an invalid date.');
  }
  return { kind, scheduledAt: `${day}T${hour}:${minute}:00+07:00` };
}

export function encryptImage(image, hexKey) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), nonce);
  return Buffer.concat([nonce, cipher.update(image), cipher.final(), cipher.getAuthTag()]);
}

async function readPost(folder) {
  const postId = path.basename(folder);
  const schedule = postSchedule(postId);
  const [caption, image, brief] = await Promise.all(['caption.md', 'image.png', 'brief.md'].map(async (name) => {
    try {
      return await readFile(path.join(folder, name));
    } catch {
      throw new MarketingError(`Cannot read ${name} for ${postId}.`);
    }
  }));
  if (!caption.toString('utf8').trim() || !brief.toString('utf8').trim()) {
    throw new MarketingError('caption.md and brief.md must contain text.');
  }
  if (image.length < 33 || !image.subarray(0, 8).equals(PNG_SIGNATURE) || image.toString('ascii', 12, 16) !== 'IHDR'
    || image.readUInt32BE(16) !== 1080 || image.readUInt32BE(20) !== 1350) {
    throw new MarketingError('image.png must be a 1080×1350 PNG.');
  }
  return { image, payload: {
    type: 'post_package', postId, ...schedule, caption: caption.toString('utf8'), imageSha256: sha256(image), brief: brief.toString('utf8'),
  } };
}

async function request(fetcher, url, options, name) {
  let result;
  try {
    result = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new MarketingError(`${name} request failed or timed out.`);
  }
  if (!result.ok) {
    await result.body?.cancel().catch(() => {});
    throw new MarketingError(`${name} returned HTTP ${result.status}.`);
  }
  return result;
}

async function upload(fetcher, config, image) {
  const result = await request(fetcher, `https://ntfy.sh/${config.replyTopic}-up`, {
    method: 'PUT',
    headers: { Filename: 'post.bin', 'Content-Type': 'application/octet-stream' },
    body: encryptImage(image, config.replyKey),
  }, 'ntfy upload');
  const data = await result.json().catch(() => null);
  const attachment = data?.attachment?.url;
  const url = typeof attachment === 'string' && URL.canParse(attachment) ? new URL(attachment) : null;
  if (url?.origin !== 'https://ntfy.sh' || url.username || url.password) {
    throw new MarketingError('ntfy did not return a valid attachment URL.');
  }
  return url.href;
}

async function readReceipt(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new MarketingError('Cannot read sent.json.');
  }
}

export async function sendPostPackage(dir, {
  loadConfig, fetcher = fetch, postChat, retryDelay = delay,
}) {
  const folder = path.resolve(dir);
  const { image, payload } = await readPost(folder);
  const { postId } = payload;
  const revision = sha256(JSON.stringify(payload));
  const receiptFile = path.join(folder, 'sent.json');
  const lockFile = path.join(folder, '.sending');
  const lock = await open(lockFile, 'wx').catch(() => {
    throw new MarketingError(`Cannot lock the post ${postId} for delivery.`);
  });
  try {
    let receipt = await readReceipt(receiptFile);
    if (receipt?.revision !== revision) {
      const config = await loadConfig();
      let imageUrl;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          imageUrl ??= await upload(fetcher, config, image);
          const result = await request(fetcher, config.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Webhook-Secret': config.secret,
              'Idempotency-Key': revision,
            },
            body: JSON.stringify({ ...payload, imageUrl }),
          }, 'Poke webhook');
          await result.body?.cancel().catch(() => {});
          break;
        } catch (error) {
          if (attempt === 3) throw error;
          await retryDelay(attempt * 1000);
        }
      }
      receipt = { postId, revision, imageSha256: payload.imageSha256, sentAt: new Date().toISOString() };
      await writeReceipt(receiptFile, receipt);
    }
    if (!receipt.chatPostedAt) {
      try {
        await postChat(`MKT: đã gửi bài ${postId} cho Poke`);
      } catch {
        throw new MarketingError(`Poke đã nhận bài ${postId}, nhưng chưa báo được vào chat office.`);
      }
      receipt.chatPostedAt = new Date().toISOString();
      await writeReceipt(receiptFile, receipt);
    }
    return receipt;
  } finally {
    await lock.close();
    await unlink(lockFile);
  }
}

async function writeReceipt(file, receipt) {
  const partial = `${file}.tmp`;
  try {
    await writeFile(partial, `${JSON.stringify(receipt, null, 2)}\n`);
    await rename(partial, file);
  } catch {
    throw new MarketingError('Poke đã nhận bài nhưng không ghi được sent.json.');
  }
}
