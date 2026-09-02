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
}

/**
 * Bump whenever `costOf`'s FORMULA changes (not the price table — that is fingerprinted
 * from its own values). Session costs are stored in SQLite, so without this a change to
 * the multipliers below would leave every stored number silently computed under rules
 * that no longer exist. See indexer.pricingSignature.
 */
export const PRICING_REVISION = 1;

/** Cache writes cost more than fresh input, cache reads far less. Covered by PRICING_REVISION. */
export const CACHE_WRITE_MULTIPLIER = 1.25;
export const CACHE_READ_MULTIPLIER = 0.1;

export const DEFAULT_PRICING: Record<string, ModelPrice> = {
  "claude-fable-5-1": { input: 10, output: 50 },
  "claude-fable-5": { input: 10, output: 50 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

export interface TokenCounts {
  inputTokens: number;
  cacheCreation: number;
  cacheRead: number;
  outputTokens: number;
}

export function priceFor(model: string | null, cfg: Config): ModelPrice | null {
  if (!model) return null;
  const table = { ...DEFAULT_PRICING, ...(cfg.modelPricing ?? {}) };
  if (table[model]) return table[model]!;
  // Version suffixes come and go; fall back to the longest configured prefix match.
  const prefix = Object.keys(table)
    .filter((id) => model.startsWith(id))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? table[prefix]! : null;
}

/** USD for one request's tokens, or null when the model has no known price. */
export function costOf(model: string | null, tokens: TokenCounts, cfg: Config): number | null {
  const price = priceFor(model, cfg);
  if (!price) return null;
  const perToken = price.input / 1_000_000;
  const outPerToken = price.output / 1_000_000;
  return (
    tokens.inputTokens * perToken +
    tokens.cacheCreation * perToken * CACHE_WRITE_MULTIPLIER +
    tokens.cacheRead * perToken * CACHE_READ_MULTIPLIER +
    tokens.outputTokens * outPerToken
  );
}
