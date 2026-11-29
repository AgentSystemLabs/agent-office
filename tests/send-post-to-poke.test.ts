import assert from 'node:assert/strict';
import { createDecipheriv, createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { readPokeConfig } from '../scripts/marketing/poke-config.mjs';
import { encryptImage, postSchedule, sendPostPackage } from '../scripts/marketing/post-package.mjs';
import { decodeReply } from '../scripts/marketing/poke-replies.mjs';

const config = { replyKey: 'ab'.repeat(32), replyTopic: 'marketing-test', secret: 'a-test-webhook-secret', url: 'https://example.com/webhook' };
const postId = '2026-11-29-2130-meme';
const bytes = Buffer.from('89504e470d0a1a0a0000000d494844520000043800000546080200000000000000', 'hex');

async function post(t: TestContext, image = true) {
  const root = await mkdtemp(path.join(tmpdir(), 'marketing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = path.join(root, postId);
  await mkdir(folder);
  await writeFile(path.join(folder, 'caption.md'), 'Chốt đơn trong mơ 😺');
  await writeFile(path.join(folder, 'brief.md'), 'Meme nguyên bản.');
  if (image) await writeFile(path.join(folder, 'image.png'), bytes);
  return folder;
}

test('uploads and decrypts a marketing attachment, and records a single delivery', async (t) => {
  const folder = await post(t);
  const requests: { url: string; method: string }[] = [];
  const chats: string[] = [];
  const options = {
    loadConfig: async () => config,
    postChat: async (text: string) => { chats.push(text); },
    fetcher: async (url: string, init: RequestInit) => {
      requests.push({ url, method: init.method! });
      const headers = new Headers(init.headers);
      if (init.method === 'PUT') {
        assert.equal(headers.get('Filename'), 'post.bin');
        const data = init.body as Buffer;
        const decrypt = createDecipheriv('aes-256-gcm', Buffer.from(config.replyKey, 'hex'), data.subarray(0, 12));
        decrypt.setAuthTag(data.subarray(-16));
        assert.deepEqual(Buffer.concat([decrypt.update(data.subarray(12, -16)), decrypt.final()]), bytes);
        return Response.json({ attachment: { url: 'https://ntfy.sh/file/example' } });
      }
      assert.equal(headers.get('X-Webhook-Secret'), config.secret);
      assert.match(headers.get('Idempotency-Key') ?? '', /^[a-f0-9]{64}$/);
      assert.deepEqual(JSON.parse(init.body as string), {
        type: 'post_package', postId, kind: 'meme', scheduledAt: '2026-11-29T21:30:00+07:00',
        caption: 'Chốt đơn trong mơ 😺', brief: 'Meme nguyên bản.',
        imageSha256: createHash('sha256').update(bytes).digest('hex'), imageUrl: 'https://ntfy.sh/file/example',
      });
      return new Response(null, { status: 204 });
    },
  };
  const receipt = await sendPostPackage(folder, options);
  assert.deepEqual(await sendPostPackage(folder, options), receipt);
  assert.deepEqual(JSON.parse(await readFile(path.join(folder, 'sent.json'), 'utf8')), receipt);
  assert.deepEqual(requests, [
    { url: 'https://ntfy.sh/marketing-test-up', method: 'PUT' },
    { url: config.url, method: 'POST' },
  ]);
  assert.deepEqual(chats, [`MKT: đã gửi bài ${postId} cho Poke`]);
});

test('does not load credentials or send a partial post', async (t) => {
  const folder = await post(t, false);
  const options = {
    loadConfig: async () => assert.fail('loaded credentials'),
    fetcher: async () => assert.fail('sent a request'),
    postChat: async () => assert.fail('announced success'),
  };
  await assert.rejects(sendPostPackage(folder, options), /Cannot read image.png/);
});

test('retries the webhook up to three times and hides transport errors that contain secrets', async (t) => {
  const folder = await post(t);
  let uploads = 0;
  let sends = 0;
  await assert.rejects(sendPostPackage(folder, {
    loadConfig: async () => config,
    postChat: async () => assert.fail('announced success'),
    retryDelay: async () => {},
    fetcher: async (_: string, init: RequestInit) => {
      if (init.method === 'PUT') {
        uploads++;
        return Response.json({ attachment: { url: 'https://ntfy.sh/file/example' } });
      }
      sends++;
      throw Error(`Private details: ${config.url} ${config.secret} ${config.replyTopic} ${config.replyKey}`);
    },
  }), { message: 'Poke webhook request failed or timed out.' });
  assert.equal(uploads, 1);
  assert.equal(sends, 3);
  await assert.rejects(readFile(path.join(folder, 'sent.json')), { code: 'ENOENT' });
});

test('config errors omit secret-bearing paths, and invalid dates are rejected', async () => {
  await assert.rejects(readPokeConfig('.', { POKE_ENV_FILE: config.secret }), { message: 'Cannot read .poke-webhook.env.' });
  assert.throws(() => postSchedule('2026-02-30-2130-meme'), /invalid date/);
});

test('only authenticated Poke replies can dispatch a marketing prompt', () => {
  const now = Date.now();
  const encrypted = encryptImage(Buffer.from(JSON.stringify({ kind: 'desk', deskId: 'desk-10', ts: now, text: 'Lên lịch thử.' })), config.replyKey);
  const frame = { id: '1', event: 'message', message: encrypted.toString('base64') };
  assert.deepEqual(decodeReply(frame, config.replyKey, now), { prompt: 'Lên lịch thử.' });
  assert.equal(decodeReply(frame, 'ff'.repeat(32), now), null);
  assert.equal(decodeReply(frame, config.replyKey, now + 43_200_001), null);
});
