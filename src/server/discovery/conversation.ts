import type { FileHandle } from 'node:fs/promises';
import type { Conversation } from '../../shared/m1.js';

type Message = Conversation['messages'][number];
const blockSize = 1024 * 1024;

// Keep cursors in file bytes. Decode only whole rows, never a partial append or tool fragment.
export async function conversationPage(
  fd: FileHandle, end: number, parse: (line: string) => Message | undefined,
): Promise<Conversation> {
  const page: Conversation = { messages: [] };
  const { messages } = page;
  const parts: Buffer[] = [];
  let length = 0, newline = -1;
  // Bound work even for a log with no public messages. The cursor can continue the scan.
  scan: for (let i = 0; end > 0 && i < 16; i++) {
    const bytes = Buffer.alloc(Math.min(end, blockSize));
    end -= bytes.length;
    if ((await fd.read(bytes, 0, bytes.length, end)).bytesRead !== bytes.length) return { messages: [] };
    for (let stop = bytes.length; stop > 0;) {
      const begin = bytes.lastIndexOf(10, stop - 1) + 1;
      // A short public message can share its row with a large attachment.
      const crlf = (parts.at(-1)?.at(-1) ?? bytes[stop - 1]) === 13;
      if (newline - (end + begin) > 8 * blockSize + (crlf ? 1 : 0)) {
        page.skipped = true;
        newline = -1;
        parts.length = 0;
      }
      if (newline >= 0 && newline > end + begin) {
        const fragment = bytes.subarray(begin, stop);
        if (!begin && end) {
          parts.unshift(fragment);
          break;
        }
        const item = parse((parts.length ? Buffer.concat([fragment, ...parts]) : fragment).toString('utf8'));
        parts.length = 0;
        if (item) {
          // Look ahead one public message to avoid offering an empty page.
          if (messages.length === 40 || (messages.length && length + item.text.length > 64 * 1024)) {
            end = newline + 1;
            break scan;
          }
          messages.push(item);
          length += item.text.length;
        }
      }
      stop = begin - 1;
      newline = begin ? end + stop : -1;
    }
  }
  messages.reverse().sort((a, b) => a.at - b.at);
  // If the scan budget ran out mid-row, retry from its terminating newline.
  if (end) page.before = newline >= 0 ? newline + 1 : end;
  return page;
}
