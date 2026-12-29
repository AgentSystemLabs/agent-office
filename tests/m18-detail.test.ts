import assert from 'node:assert/strict';
import type { FileHandle } from 'node:fs/promises';
import test from 'node:test';
import { conversationPage } from '../src/server/discovery/conversation.js';
import { safeMessage } from '../src/server/m1/detail.js';

const MiB = 1024 * 1024;
const row = (text: string) => JSON.stringify({ text }) + '\n';

function transcript(data: Buffer) {
  const fd = {
    async read(buffer: Buffer, offset: number, length: number, position: number) {
      return { buffer, bytesRead: data.copy(buffer, offset, position, position + length) };
    },
  } as FileHandle;
  return (end = data.length) => conversationPage(fd, end, line => {
    const { text } = JSON.parse(line);
    if (text) return { at: 1, role: 'user', text };
  });
}

test('Windows CRLF split across read blocks does not make an 8 MiB row oversized', async () => {
  const full = JSON.stringify({ text: 'edge' }).padEnd(8 * MiB);
  const tail = '{}'.padEnd(MiB - 2) + '\n';
  const page = await transcript(Buffer.from(full + '\r\n' + tail))();
  assert.deepEqual(page.messages.map(m => m.text), ['edge']);
  assert.equal(page.skipped, undefined);
  const over = await transcript(Buffer.from(full + ' \n'))();
  assert.deepEqual(over, { messages: [], skipped: true });
});

test('Text budget preserves equal rows on either side of a cursor and a single truncation marker', async () => {
  const repeated = '同'.repeat(32768);
  const marked = safeMessage('长'.repeat(65537));
  const read = transcript(Buffer.from(row(marked) + row(repeated).repeat(3) + row('新')));
  const newest = await read();
  assert.deepEqual(newest.messages.map(m => m.text.length), [32768, 1]);
  assert(newest.before);
  const older = await read(newest.before);
  assert.deepEqual(older.messages.map(m => m.text.length), [32768, 32768]);
  assert(older.before && older.before < newest.before);
  const oldest = await read(older.before);
  assert.deepEqual(oldest.messages.map(m => m.text), [marked]);
  assert.equal(oldest.before, undefined);
});

test('A tool-only middle page advances to earlier public rows and ignores an unfinished append', async () => {
  const tool = Buffer.from('{}'.padEnd(MiB - 1) + '\n');
  const read = transcript(Buffer.concat([
    Buffer.from(row('早')), ...Array(33).fill(tool), Buffer.from(row('新') + '{"text":'),
  ]));
  const newest = await read();
  assert.deepEqual(newest.messages.map(m => m.text), ['新']);
  assert(newest.before);
  const gap = await read(newest.before);
  assert.deepEqual(gap.messages, []);
  assert(gap.before && gap.before < newest.before);
  const oldest = await read(gap.before);
  assert.deepEqual(oldest.messages.map(m => m.text), ['早']);
  assert.equal(oldest.before, undefined);
});
