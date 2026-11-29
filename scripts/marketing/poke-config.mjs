import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export class MarketingError extends Error {}

// Same upward search as the office's Poke webhook integration.
export function findRepoRoot(startDir) {
  let dir = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new MarketingError('Agent Office package.json was not found.');
    dir = parent;
  }
}

export async function readPokeConfig(startDir, env = process.env) {
  const file = env.POKE_ENV_FILE || path.join(findRepoRoot(startDir), '.poke-webhook.env');
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    throw new MarketingError('Cannot read .poke-webhook.env.');
  }
  const values = new Map();
  for (const line of raw.split(/\r?\n/)) {
    const match = /^\s*(POKE_[A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, name, value] = match;
    values.set(name, value.replace(/^(["'])(.*)\1$/, '$2'));
  }
  const rawUrl = values.get('POKE_WEBHOOK_URL') ?? '';
  const url = URL.canParse(rawUrl) ? new URL(rawUrl) : null;
  const secret = values.get('POKE_WEBHOOK_SECRET');
  const replyTopic = values.get('POKE_REPLY_TOPIC') ?? '';
  const replyKey = values.get('POKE_REPLY_KEY') ?? '';
  if (url?.protocol !== 'https:' || url.username || url.password) {
    throw new MarketingError('POKE_WEBHOOK_URL must be an HTTPS URL.');
  }
  if (!secret || !/^[\x21-\x7e]+$/.test(secret)) {
    throw new MarketingError('POKE_WEBHOOK_SECRET is missing or invalid.');
  }
  if (!/^[a-zA-Z0-9_-]{1,61}$/.test(replyTopic)) {
    throw new MarketingError('POKE_REPLY_TOPIC is missing or invalid.');
  }
  if (!/^[a-fA-F0-9]{64}$/.test(replyKey)) {
    throw new MarketingError('POKE_REPLY_KEY must contain 64 hex digits.');
  }
  return { url: url.href, secret, replyTopic, replyKey };
}
