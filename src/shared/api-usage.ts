// The office's API-spending monitor (see features/tv): what each paid provider costs, and how its
// remaining balance is turned into "≈ N more videos / images / tokens". Types and the per-unit cost
// table live here so the client's detail view and the server's aggregator (server/api-usage.ts) share
// them. No secrets live here: keys stay on the server, in the environment or a config file.

/** The paid providers the office tracks. */
export type ApiProviderId = 'deepseek' | 'openai' | 'anthropic' | 'resend' | 'fal' | 'suno';

export const API_PROVIDER_IDS: readonly ApiProviderId[] = ['deepseek', 'openai', 'anthropic', 'resend', 'fal', 'suno'];

/** Where a provider's numbers come from, which decides how the panel treats them. */
export type ApiStatus = 'ok' | 'unavailable' | 'unkeyed' | 'manual';

/** One thing a provider's remaining balance can buy, and its approximate unit cost. */
export interface ApiUnitRate {
  /** What kind of thing it is, for the detail view's labels. */
  kind: 'tokens' | 'images' | 'videos' | 'emails' | 'songs';
  /** How it reads on the cards, e.g. "FLUX images", "video seconds", "M tokens". */
  label: string;
  /** Approximate USD cost of one unit. */
  perUnitUsd: number;
}

/** One provider's card on the monitor. */
export interface ApiProviderCard {
  id: ApiProviderId;
  name: string;
  emoji: string;
  /** The dollar amount left. null when there is no balance figure to show. */
  balanceUsd: number | null;
  /** The dollar amount used so far. null when there is no usage figure. */
  usedUsd: number | null;
  status: ApiStatus;
  /** Why the numbers come from where they do (the detail view shows it). */
  note: string;
  /** What the balance can still produce, as ready-to-show lines like "≈ 800 FLUX images". */
  whatsLeft: string[];
  /** The per-unit costs behind "what's left", for the detail view. */
  units: ApiUnitRate[];
  /** When the balance/usage was last read, if it was read at all. */
  fetchedAt: number | null;
}

/** What the endpoint sends the browser: every provider, for the cards and the detail view. */
export interface ApiUsageState {
  providers: ApiProviderCard[];
  /** When this snapshot was assembled (server time). */
  at: number;
}

export const API_PROVIDER_META: Record<ApiProviderId, { name: string; emoji: string }> = {
  deepseek: { name: 'DeepSeek', emoji: '🐋' },
  openai: { name: 'OpenAI', emoji: '🤖' },
  anthropic: { name: 'Anthropic', emoji: '🎪' },
  resend: { name: 'Resend', emoji: '✉️' },
  fal: { name: 'fal.ai', emoji: '🎨' },
  suno: { name: 'Suno', emoji: '🎵' },
};

/**
 * The per-unit cost table. These are approximate list-price figures used only to turn a remaining
 * balance into a "what's left" estimate; a provider's real bill is what its own API/dashboard says.
 */
export const API_UNIT_RATES: Record<ApiProviderId, ApiUnitRate[]> = {
  // DeepSeek bills per token; a blended ~$0.50 per million tokens reads well on the monitor.
  deepseek: [{ kind: 'tokens', label: 'M tokens', perUnitUsd: 0.5 }],
  // OpenAI and Anthropic are post-paid; the blended per-million figures are for a mid-tier model.
  openai: [{ kind: 'tokens', label: 'M tokens', perUnitUsd: 4 }],
  anthropic: [{ kind: 'tokens', label: 'M tokens', perUnitUsd: 12 }],
  // Resend bills per email (~$1.00 per 1,000).
  resend: [{ kind: 'emails', label: 'emails', perUnitUsd: 0.001 }],
  // fal.ai's headline units: FLUX images by megapixel, and video generation by the second.
  fal: [
    { kind: 'images', label: 'FLUX images', perUnitUsd: 0.025 },
    { kind: 'videos', label: 'video seconds', perUnitUsd: 0.05 },
  ],
  // Suno is a subscription; a song is a loose "what's left" for a monthly allowance.
  suno: [{ kind: 'songs', label: 'songs', perUnitUsd: 0.1 }],
};

/** A dollar amount, two decimals, with a leading sign-less number (the cards add "$" themselves). */
export function fmtUsd(amount: number): string {
  return amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** A count for "what's left": whole numbers, thousands with commas, and one decimal for big token runs. */
export function fmtCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (n >= 100) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Turns a remaining balance into "≈ N label" lines for a provider's unit costs. */
export function whatsLeftFor(balanceUsd: number, units: ApiUnitRate[]): string[] {
  if (!Number.isFinite(balanceUsd) || balanceUsd <= 0 || !units.length) return [];
  return units
    .filter((u) => u.perUnitUsd > 0)
    .map((u) => {
      const n = balanceUsd / u.perUnitUsd;
      return `≈ ${fmtCount(n)} ${u.label}`;
    });
}
