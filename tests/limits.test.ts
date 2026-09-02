import { describe, expect, it } from "vitest";
import { contextLimitFor, defaultConfig, type Config } from "../src/server/config.js";
import { costOf, priceFor } from "../src/server/pricing.js";

describe("contextLimitFor", () => {
  it("knows the current models without any configuration", () => {
    // A zero-config install must report a correct context %, not peg every 1M model at 100%.
    expect(contextLimitFor("claude-opus-5", defaultConfig)).toBe(1_000_000);
    expect(contextLimitFor("claude-sonnet-5", defaultConfig)).toBe(1_000_000);
    expect(contextLimitFor("claude-haiku-4-5", defaultConfig)).toBe(200_000);
  });

  it("falls back to the default for a model it has never heard of", () => {
    // "<synthetic>" is a Claude Code internal marker that appears in real transcripts.
    expect(contextLimitFor("<synthetic>", defaultConfig)).toBe(200_000);
    expect(contextLimitFor(null, defaultConfig)).toBe(200_000);
  });

  it("inherits a known model's window through a dated suffix", () => {
    expect(contextLimitFor("claude-opus-5-20260101", defaultConfig)).toBe(1_000_000);
  });

  it("lets config override a shipped limit", () => {
    const cfg: Config = { ...defaultConfig, modelContextLimits: { ...defaultConfig.modelContextLimits, "claude-opus-5": 200_000 } };
    expect(contextLimitFor("claude-opus-5", cfg)).toBe(200_000);
  });
});

describe("costOf", () => {
  const tokens = { inputTokens: 1_000_000, cacheCreation: 0, cacheRead: 0, outputTokens: 0 };

  it("prices a known model and declines an unknown one", () => {
    expect(costOf("claude-opus-5", tokens, defaultConfig)).toBeCloseTo(5, 5);
    // Null, not zero: an unpriced model must not look free.
    expect(costOf("<synthetic>", tokens, defaultConfig)).toBeNull();
    expect(costOf(null, tokens, defaultConfig)).toBeNull();
  });

  it("applies the cache multipliers", () => {
    expect(costOf("claude-opus-5", { inputTokens: 0, cacheCreation: 1_000_000, cacheRead: 0, outputTokens: 0 }, defaultConfig)).toBeCloseTo(6.25, 5);
    expect(costOf("claude-opus-5", { inputTokens: 0, cacheCreation: 0, cacheRead: 1_000_000, outputTokens: 0 }, defaultConfig)).toBeCloseTo(0.5, 5);
  });

  it("lets config override a shipped price", () => {
    const cfg: Config = { ...defaultConfig, modelPricing: { "claude-opus-5": { input: 1, output: 2 } } };
    expect(costOf("claude-opus-5", tokens, cfg)).toBeCloseTo(1, 5);
    expect(priceFor("claude-opus-5", cfg)).toEqual({ input: 1, output: 2 });
  });
});
