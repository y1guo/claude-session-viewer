import { describe, expect, it } from "vitest";
import { contextLimitFor, defaultConfig, type Config } from "../src/server/config.js";
import { costOf, priceFor, type BilledUsage } from "../src/server/pricing.js";

describe("contextLimitFor", () => {
  it("knows the current models without any configuration", () => {
    // A zero-config install must report a correct context %, not peg every 1M model at 100%.
    expect(contextLimitFor("claude-opus-5", defaultConfig)).toBe(1_000_000);
    expect(contextLimitFor("claude-sonnet-5", defaultConfig)).toBe(1_000_000);
    expect(contextLimitFor("claude-haiku-5-5", defaultConfig)).toBe(1_000_000);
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
  const usage = (over: Partial<BilledUsage>): BilledUsage => ({
    model: "claude-opus-5",
    inputTokens: 0,
    cacheCreation5m: 0,
    cacheCreation1h: 0,
    cacheRead: 0,
    outputTokens: 0,
    speed: null,
    inferenceGeo: null,
    webSearchRequests: 0,
    ...over,
  });
  const M = 1_000_000;

  it("prices a known model and declines an unknown one", () => {
    expect(costOf(usage({ inputTokens: M }), defaultConfig)).toBeCloseTo(5, 5);
    expect(costOf(usage({ outputTokens: M }), defaultConfig)).toBeCloseTo(25, 5);
    // Null, not zero: an unpriced model must not look free.
    expect(costOf(usage({ model: "<synthetic>", inputTokens: M }), defaultConfig)).toBeNull();
    expect(costOf(usage({ model: null, inputTokens: M }), defaultConfig)).toBeNull();
  });

  it("prices cache writes by TTL", () => {
    expect(costOf(usage({ cacheCreation5m: M }), defaultConfig)).toBeCloseTo(6.25, 5);
    expect(costOf(usage({ cacheCreation1h: M }), defaultConfig)).toBeCloseTo(10, 5);
  });

  it("prices cache reads per model", () => {
    expect(costOf(usage({ cacheRead: M }), defaultConfig)).toBeCloseTo(0.5, 5);
    // Fable 5.1 reads bill at 0.025x; Fable 5 keeps the standard 0.1x.
    expect(costOf(usage({ model: "claude-fable-5-1", cacheRead: M }), defaultConfig)).toBeCloseTo(0.25, 5);
    expect(costOf(usage({ model: "claude-fable-5", cacheRead: M }), defaultConfig)).toBeCloseTo(1, 5);
  });

  it("does not let a dated Fable 5 id inherit Fable 5.1 pricing", () => {
    expect(costOf(usage({ model: "claude-fable-5-20260101", cacheRead: M }), defaultConfig)).toBeCloseTo(1, 5);
    expect(costOf(usage({ model: "claude-fable-5-1-20260801", cacheRead: M }), defaultConfig)).toBeCloseTo(0.25, 5);
  });

  it("prices a newer version on its own, never at an older one's rate", () => {
    expect(costOf(usage({ model: "claude-opus-5-6", inputTokens: M, cacheRead: M, outputTokens: M }), defaultConfig)).toBeCloseTo(24.2, 5);
    expect(costOf(usage({ model: "claude-opus-5-6[1m]", outputTokens: M }), defaultConfig)).toBeCloseTo(20, 5);
    expect(costOf(usage({ model: "claude-opus-5-9", inputTokens: M }), defaultConfig)).toBeNull();
  });

  it("prices a long prompt by its whole length, cached or not", () => {
    const haiku = { model: "claude-haiku-5-5", outputTokens: M };
    expect(costOf(usage({ ...haiku, cacheRead: 100_000 }), defaultConfig)).toBeCloseTo(0.501, 5);
    expect(costOf(usage({ ...haiku, cacheRead: 100_001 }), defaultConfig)).toBeCloseTo(2.505, 5);
  });

  it("applies fast-mode rates only where the model has them", () => {
    expect(costOf(usage({ speed: "fast", inputTokens: M, outputTokens: M }), defaultConfig)).toBeCloseTo(60, 5);
    // Cache multipliers stack on the fast input price.
    expect(costOf(usage({ speed: "fast", cacheCreation5m: M }), defaultConfig)).toBeCloseTo(12.5, 5);
    expect(costOf(usage({ model: "claude-opus-4-6", speed: "fast", inputTokens: M }), defaultConfig)).toBeCloseTo(5, 5);
  });

  it("adds the US inference premium to tokens but not to web searches", () => {
    expect(costOf(usage({ inferenceGeo: "us", inputTokens: M }), defaultConfig)).toBeCloseTo(5.5, 5);
    expect(costOf(usage({ inferenceGeo: "us", webSearchRequests: 10 }), defaultConfig)).toBeCloseTo(0.1, 5);
  });

  it("lets config override a shipped price", () => {
    const cfg: Config = { ...defaultConfig, modelPricing: { "claude-opus-5": { input: 1, output: 2 } } };
    expect(costOf(usage({ inputTokens: M }), cfg)).toBeCloseTo(1, 5);
    expect(priceFor("claude-opus-4-6", cfg)).toEqual({ input: 5, output: 25 });
  });

  it("merges an override into the shipped entry instead of dropping its other rates", () => {
    const cfg: Config = {
      ...defaultConfig,
      modelPricing: { "claude-fable-5-1": { input: 20, output: 100 }, "claude-opus-5": { input: 6, output: 30 } },
    };
    // Fable 5.1 keeps its 0.025x cache reads; Opus 5 keeps its fast rates.
    expect(costOf(usage({ model: "claude-fable-5-1", cacheRead: M }), cfg)).toBeCloseTo(0.5, 5);
    expect(costOf(usage({ speed: "fast", inputTokens: M }), cfg)).toBeCloseTo(10, 5);
  });
});
