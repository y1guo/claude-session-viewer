import type { Config } from "./config.js";

/**
 * Cost estimation.
 *
 * These are Anthropic first-party API list prices in USD per million tokens. Two caveats
 * that belong next to the numbers, not in a footnote:
 *
 *  - If you use Claude through a subscription, this is NOT your bill. It is what the same
 *    token traffic would have cost at API list prices — useful for comparing sessions to
 *    each other and for sizing, not for accounting.
 *  - Prices change. Every value here is overridable in config (`modelPricing`), and an
 *    unknown model contributes nothing rather than guessing.
 */

export interface ModelPrice {
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens. */
  output: number;
  /** Cache-read price as a fraction of `input`, when it differs from CACHE_READ_MULTIPLIER. */
  cacheReadMultiplier?: number;
  /** Input/output prices under fast mode (`usage.speed: "fast"`), for models that offer it. */
  fast?: { input: number; output: number };
  /** Prices for a request whose whole prompt, cached or not, is longer than `above` tokens. */
  longPrompt?: { above: number; input: number; output: number };
}

/**
 * Bump whenever `costOf`'s FORMULA changes (not the price table — that is fingerprinted
 * from its own values). Costs are stored in SQLite, so without this a change to the
 * multipliers below would leave every stored number silently computed under rules that
 * no longer exist. See indexer.pricingSignature.
 */
export const PRICING_REVISION = 3;

/** Multipliers on the input price. Covered by PRICING_REVISION. */
export const CACHE_WRITE_5M_MULTIPLIER = 1.25;
export const CACHE_WRITE_1H_MULTIPLIER = 2;
export const CACHE_READ_MULTIPLIER = 0.1;
/** US-only inference (`inference_geo: "us"`) applies to every token category. */
export const US_INFERENCE_MULTIPLIER = 1.1;
/** USD per server-side web search, on top of tokens. */
export const WEB_SEARCH_USD = 0.01;

export const DEFAULT_PRICING: Record<string, ModelPrice> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheReadMultiplier: 0.025, fast: { input: 16, output: 80 } },
  "claude-fable-5-1": { input: 10, output: 50, cacheReadMultiplier: 0.025 },
  "claude-fable-5": { input: 10, output: 50 },
  "claude-opus-5-6": { input: 4, output: 20, cacheReadMultiplier: 0.05, fast: { input: 8, output: 40 } },
  "claude-opus-5-5": { input: 4, output: 20, cacheReadMultiplier: 0.05, fast: { input: 8, output: 40 } },
  "claude-opus-5": { input: 5, output: 25, fast: { input: 10, output: 50 } },
  "claude-opus-4-8": { input: 5, output: 25, fast: { input: 10, output: 50 } },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheReadMultiplier: 0.05 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheReadMultiplier: 0.05 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, longPrompt: { above: 100_000, input: 0.5, output: 2.5 } },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

/** The billable parts of one API response's `usage`. */
export interface BilledUsage {
  model: string | null;
  inputTokens: number;
  cacheCreation5m: number;
  cacheCreation1h: number;
  cacheRead: number;
  outputTokens: number;
  speed: string | null;
  inferenceGeo: string | null;
  webSearchRequests: number;
}

/**
 * The built-in table with config overrides applied. Each override merges into the shipped
 * entry, so setting only `input`/`output` keeps a model's `cacheReadMultiplier` and
 * `fast` rates instead of silently reverting them to the defaults.
 */
export function pricingTable(cfg: Config): Record<string, ModelPrice> {
  const table = { ...DEFAULT_PRICING };
  for (const [model, price] of Object.entries(cfg.modelPricing ?? {})) table[model] = { ...DEFAULT_PRICING[model], ...price };
  return table;
}

export function priceFor(model: string | null, cfg: Config): ModelPrice | null {
  if (!model) return null;
  const table = pricingTable(cfg);
  if (table[model]) return table[model]!;
  // Dates and tags such as `[1m]` come and go after an id. A further version number is another
  // model with its own price, so it must not inherit this one's.
  const prefix = Object.keys(table)
    .filter((id) => model.startsWith(id) && /^(?!-\d{1,2}(?!\d))[^\d]/.test(model.slice(id.length)))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? table[prefix]! : null;
}

/** One request's price split by what was paid for. The parts add up to `costOf`. */
export interface CostParts {
  input: number;
  write: number;
  read: number;
  output: number;
  search: number;
}

/** The parts of one request's price, or null when the model has no known price. */
export function costPartsOf(usage: BilledUsage, cfg: Config): CostParts | null {
  const price = priceFor(usage.model, cfg);
  if (!price) return null;
  const prompt = usage.inputTokens + usage.cacheCreation5m + usage.cacheCreation1h + usage.cacheRead;
  const standard = price.longPrompt && prompt > price.longPrompt.above ? price.longPrompt : price;
  // A fast request on a model without fast pricing ran (and bills) at standard speed.
  const rates = usage.speed === "fast" && price.fast ? price.fast : standard;
  const geo = usage.inferenceGeo === "us" ? US_INFERENCE_MULTIPLIER : 1;
  const inPerToken = (rates.input / 1_000_000) * geo;
  return {
    input: usage.inputTokens * inPerToken,
    write: usage.cacheCreation5m * inPerToken * CACHE_WRITE_5M_MULTIPLIER + usage.cacheCreation1h * inPerToken * CACHE_WRITE_1H_MULTIPLIER,
    read: usage.cacheRead * inPerToken * (price.cacheReadMultiplier ?? CACHE_READ_MULTIPLIER),
    output: usage.outputTokens * (rates.output / 1_000_000) * geo,
    search: usage.webSearchRequests * WEB_SEARCH_USD,
  };
}

/** USD for one request, or null when the model has no known price. */
export function costOf(usage: BilledUsage, cfg: Config): number | null {
  const p = costPartsOf(usage, cfg);
  return p && p.input + p.write + p.read + p.output + p.search;
}
