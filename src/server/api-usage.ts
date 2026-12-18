// The office's API-spending aggregator: reads each paid provider's balance or usage from its own API
// (server-side, with keys from the environment), folds in any manually-configured allowances, and
// turns what's left into "≈ N images / videos / tokens". The result is cached for a few minutes and
// served over GET /api/usage (see http/routes/usage.ts). Keys never leave this process.
//
// Where a provider exposes no balance/usage API (Suno, Resend) or its key isn't set, its card comes
// from `.agent-office/api-usage.json` (allowances and used amounts, gitignored), and its status is
// "manual" / "unkeyed" / "unavailable" rather than a made-up number.
//
//   { "allowances": { "openai": 50, "anthropic": 25, "resend": 10, "fal": 20, "suno": 30 },
//     "used": { "resend": 1.2 } }
//
// An allowance is "how much is left" for a provider without a balance API; "used" is what the office's
// own call counter/logs have spent. DeepSeek reads its balance live; OpenAI and Anthropic read usage.

import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config } from './config.js';
import { API_PROVIDER_IDS, API_PROVIDER_META, API_UNIT_RATES, whatsLeftFor, type ApiProviderCard, type ApiStatus, type ApiUsageState } from '../shared/api-usage.js';

const CACHE_MS = 3 * 60 * 1000; // a few minutes, so a glance at the TV doesn't hammer every provider
const FETCH_TIMEOUT_MS = 8_000;
/** Approximate CNY → USD, for a DeepSeek balance reported in CNY. An estimate, like the cost table. */
const CNY_PER_USD = 0.14;

type ProviderId = (typeof API_PROVIDER_IDS)[number];
type Allowances = Partial<Record<ProviderId, number>>;

export interface ApiUsageConfig {
  /** Manually-set "how much is left" per provider, for ones without a balance API. */
  allowances: Allowances;
  /** Manually-set "how much has been used" per provider, from the office's own counter/logs. */
  used: Allowances;
}

function envKey(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

/** A provider's API key from opencode's own auth store (~/.local/share/opencode/auth.json), the fallback when no env var is set. */
function opencodeKey(provider: string): string | undefined {
  try {
    const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
    const auth = JSON.parse(readFileSync(path.join(base, 'opencode', 'auth.json'), 'utf8')) as Record<string, { key?: unknown } | undefined>;
    const key = auth[provider]?.key;
    return typeof key === 'string' && key.trim() ? key.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** The manual config, if any: `.agent-office/api-usage.json` next to the office's own config.json. */
export function readApiUsageConfig(cfg: Config): ApiUsageConfig {
  const file = path.join(cfg.dataDir, 'api-usage.json');
  try {
    if (!existsSync(file)) return { allowances: {}, used: {} };
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { allowances?: unknown; used?: unknown };
    const nums = (v: unknown): Allowances => {
      const out: Allowances = {};
      if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
      for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
        if ((API_PROVIDER_IDS as readonly string[]).includes(k) && typeof n === 'number' && Number.isFinite(n) && n >= 0) out[k as ProviderId] = n;
      }
      return out;
    };
    return { allowances: nums(raw.allowances), used: nums(raw.used) };
  } catch {
    return { allowances: {}, used: {} };
  }
}

/** One provider read: what the balance/usage says now. */
interface ProviderRead {
  balanceUsd: number | null;
  usedUsd: number | null;
  status: ApiStatus;
  note: string;
  fetchedAt: number | null;
}

async function request(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function err(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** DeepSeek: GET /user/balance → the only paid provider here with a real balance figure. */
async function deepseek(): Promise<ProviderRead> {
  const key = envKey('DEEPSEEK_API_KEY') ?? opencodeKey('deepseek');
  if (!key) return { balanceUsd: null, usedUsd: null, status: 'unkeyed', note: 'No DeepSeek key (DEEPSEEK_API_KEY or opencode auth).', fetchedAt: null };
  try {
    const data = (await request('https://api.deepseek.com/user/balance', { headers: { Authorization: `Bearer ${key}` } })) as {
      balance_infos?: { currency?: string; total_balance?: string }[];
    };
    const infos = data.balance_infos ?? [];
    const usd = infos.find((i) => i.currency === 'USD');
    const entry = usd ?? infos[0];
    const amount = entry ? Number(entry.total_balance) : NaN;
    if (!entry || !Number.isFinite(amount)) return { balanceUsd: null, usedUsd: null, status: 'unavailable', note: 'DeepSeek returned no readable balance.', fetchedAt: Date.now() };
    return {
      balanceUsd: usd ? amount : amount * CNY_PER_USD,
      usedUsd: null,
      status: 'ok',
      note: usd ? 'Live balance from DeepSeek.' : 'Live balance from DeepSeek, converted from CNY.',
      fetchedAt: Date.now(),
    };
  } catch (e) {
    return { balanceUsd: null, usedUsd: null, status: 'unavailable', note: `DeepSeek unreachable (${err(e)}).`, fetchedAt: null };
  }
}

/** OpenAI: post-paid. GET /organization/costs (admin key) for the amount used over the last 30 days. */
async function openai(): Promise<ProviderRead> {
  const key = envKey('OPENAI_ADMIN_KEY') ?? envKey('OPENAI_API_KEY') ?? opencodeKey('openai');
  if (!key) return { balanceUsd: null, usedUsd: null, status: 'unkeyed', note: 'No OpenAI key (OPENAI_ADMIN_KEY or opencode auth).', fetchedAt: null };
  try {
    const start = Math.floor(Date.now() / 1000) - 30 * 24 * 3600;
    const data = (await request(`https://api.openai.com/v1/organization/costs?start_time=${start}&bucket_width=1d`, {
      headers: { Authorization: `Bearer ${key}` },
    })) as { data?: { results?: { amount?: { value?: number; currency?: string } }[] }[] };
    const costs = (data.data ?? []).flatMap((b) => b.results ?? []);
    const usedUsd = costs.reduce((sum, r) => {
      const a = r.amount;
      return a && a.currency === 'usd' && typeof a.value === 'number' ? sum + a.value : sum;
    }, 0);
    if (!costs.length) return { balanceUsd: null, usedUsd: null, status: 'unavailable', note: 'OpenAI returned no cost data.', fetchedAt: Date.now() };
    return { balanceUsd: null, usedUsd, status: 'ok', note: 'Usage from OpenAI (last 30 days). Set an allowance for a balance figure.', fetchedAt: Date.now() };
  } catch (e) {
    return { balanceUsd: null, usedUsd: null, status: 'unavailable', note: `OpenAI unreachable (${err(e)}).`, fetchedAt: null };
  }
}

/** Anthropic: post-paid. Admin cost report (best-effort; degrades to the manual allowance). */
async function anthropic(): Promise<ProviderRead> {
  const key = envKey('ANTHROPIC_ADMIN_KEY') ?? envKey('ANTHROPIC_API_KEY') ?? opencodeKey('anthropic');
  if (!key) return { balanceUsd: null, usedUsd: null, status: 'unkeyed', note: 'No Anthropic key (ANTHROPIC_ADMIN_KEY or opencode auth).', fetchedAt: null };
  try {
    const now = new Date();
    const start = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    const data = (await request('https://api.anthropic.com/v1/organizations/cost_report', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ starting_at: start.toISOString(), ending_at: now.toISOString(), group_by: ['model'] }),
    })) as { data?: { cost?: { amount?: number; currency?: string } }[] };
    const usedUsd = (data.data ?? []).reduce((sum, r) => {
      const c = r.cost;
      return c && c.currency === 'usd' && typeof c.amount === 'number' ? sum + c.amount : sum;
    }, 0);
    if (!(data.data ?? []).length) return { balanceUsd: null, usedUsd: null, status: 'unavailable', note: 'Anthropic returned no cost data.', fetchedAt: Date.now() };
    return { balanceUsd: null, usedUsd, status: 'ok', note: 'Usage from Anthropic (last 30 days). Set an allowance for a balance figure.', fetchedAt: Date.now() };
  } catch (e) {
    return { balanceUsd: null, usedUsd: null, status: 'unavailable', note: `Anthropic unreachable (${err(e)}).`, fetchedAt: null };
  }
}

/** A provider with no usable balance/usage API: the card is the manual config, or "unavailable". */
function manual(id: ProviderId, reason: string, config: ApiUsageConfig): ProviderRead {
  const allowance = config.allowances[id];
  const used = config.used[id];
  if (allowance === undefined) return { balanceUsd: null, usedUsd: used ?? null, status: 'unkeyed', note: reason, fetchedAt: null };
  return { balanceUsd: Math.max(0, allowance - (used ?? 0)), usedUsd: used ?? 0, status: 'manual', note: `Manual allowance — ${reason}`, fetchedAt: null };
}

function finish(id: ProviderId, read: ProviderRead, config: ApiUsageConfig): ApiProviderCard {
  const meta = API_PROVIDER_META[id];
  const units = API_UNIT_RATES[id];
  let balanceUsd = read.balanceUsd;
  let usedUsd = read.usedUsd;
  // For a live balance (DeepSeek), "used" is the allowance minus what's left, when an allowance is set.
  if (read.status === 'ok' && balanceUsd !== null && usedUsd === null && config.allowances[id] !== undefined) {
    usedUsd = Math.max(0, config.allowances[id]! - balanceUsd);
  }
  // For live usage (OpenAI/Anthropic), "left" is the allowance minus what's used, when an allowance is set.
  if (read.status === 'ok' && balanceUsd === null && usedUsd !== null && config.allowances[id] !== undefined) {
    balanceUsd = Math.max(0, config.allowances[id]! - usedUsd);
  }
  // A live read that failed (or no key) still gets the manual card when an allowance is set.
  if (read.status !== 'ok' && read.status !== 'manual' && config.allowances[id] !== undefined) {
    const used = read.usedUsd ?? config.used[id] ?? 0;
    balanceUsd = Math.max(0, config.allowances[id]! - used);
    usedUsd = used;
    read = { ...read, status: 'manual', note: `Manual allowance (${read.note})` };
  }
  return {
    id,
    name: meta.name,
    emoji: meta.emoji,
    balanceUsd,
    usedUsd,
    status: read.status,
    note: read.note,
    whatsLeft: balanceUsd === null ? [] : whatsLeftFor(balanceUsd, units),
    units,
    fetchedAt: read.fetchedAt,
  };
}

let cached: { state: ApiUsageState; at: number } | null = null;

/** Every provider's card, assembled server-side. Cached for a few minutes. */
export async function apiUsage(cfg: Config): Promise<ApiUsageState> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.state;
  const config = readApiUsageConfig(cfg);
  const reads: Record<ProviderId, Promise<ProviderRead>> = {
    deepseek: deepseek(),
    openai: openai(),
    anthropic: anthropic(),
    resend: Promise.resolve(manual('resend', 'Resend has no public balance/usage API.', config)),
    fal: Promise.resolve(manual('fal', 'fal.ai credits are set manually.', config)),
    suno: Promise.resolve(manual('suno', 'Suno is a subscription with no balance API.', config)),
  };
  const providers = await Promise.all(API_PROVIDER_IDS.map(async (id) => finish(id, await reads[id], config)));
  cached = { state: { providers, at: Date.now() }, at: Date.now() };
  return cached.state;
}
