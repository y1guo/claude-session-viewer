import { readFileSync, statSync } from "node:fs";
import { configPath } from "./paths.js";
import type { ModelPrice } from "./pricing.js";

export interface GroupRule {
  /** Label template; `{name}` placeholders are filled from named regex captures. */
  label: string;
  /** Regex matched against the session's `cwd`. */
  match: string;
}

export interface TitleExtractor {
  /** Regex over the first user prompt; named captures fill the template. */
  pattern: string;
  /** Template using `{0}` for the whole match and `{name}` for named captures. */
  template: string;
}

export interface EnricherConfig {
  name: string;
  enabled: boolean;
  /** Only sessions whose cwd contains this substring are considered. */
  when?: { cwdMatches?: string };
  /** Regex over the first user prompt; named captures fill `command` placeholders. */
  extract: string;
  /** argv, NOT a shell string. A leading `~/` is the home folder. Placeholders `{name}` come from `extract` captures. */
  command: string[];
  /** Dotted path into the command's JSON stdout, e.g. "title" or "issue.title". */
  titleFrom: string;
  /** Optional field used as a prefix, e.g. "identifier" -> "YIG-1965 · <title>". */
  prefixFrom?: string;
  timeoutMs?: number;
}

/** A command that knows which session started which, for links Claude Code did not record. */
export interface ParentSourceConfig {
  name: string;
  enabled: boolean;
  /** argv, NOT a shell string, printing a JSON array of runs. A leading `~/` is the home folder. */
  command: string[];
  /** Added to the command's environment. A leading `~/` is the home folder. */
  env?: Record<string, string>;
  /** Only runs with these values count, by dotted path, e.g. { "runtime": "claude" }. */
  where?: Record<string, string>;
  /** Dotted paths into each run: its session, the session that caused it, and when it was made. */
  sessionFrom: string;
  parentFrom: string;
  timeFrom: string;
  timeoutMs?: number;
}

export interface Config {
  port: number;
  /** Gaps longer than this end a stretch of "active" time. */
  activeGapSeconds: number;
  /** Context limits per model id, with a `default` fallback. */
  modelContextLimits: Record<string, number>;
  groups: GroupRule[];
  titleExtractors: TitleExtractor[];
  enrichers: EnricherConfig[];
  parentSources: ParentSourceConfig[];
  /** Override or extend the built-in price table (USD per million tokens). */
  modelPricing?: Record<string, ModelPrice>;
  /** Hide cost entirely — useful on a subscription, where list prices mean little. */
  showCost?: boolean;
}

/**
 * Context windows per model, so a zero-config install reports a correct context %.
 * Shipping these mirrors the price table in pricing.ts — without them every 1M-context
 * model reads as 100% full against the 200k default. Override any of them in config.
 */
export const DEFAULT_CONTEXT_LIMITS: Record<string, number> = {
  "claude-fable-5-1": 1_000_000,
  "claude-fable-5": 1_000_000,
  "claude-opus-5": 1_000_000,
  "claude-opus-4-8": 1_000_000,
  "claude-opus-4-7": 1_000_000,
  "claude-opus-4-6": 1_000_000,
  "claude-sonnet-5": 1_000_000,
  "claude-sonnet-4-6": 1_000_000,
  "claude-haiku-4-5": 200_000,
  default: 200_000,
};

/**
 * Defaults are deliberately workflow-agnostic: no user's paths, no knowledge of any
 * particular tool. A zero-config install must still produce a usable table.
 */
export const defaultConfig: Config = {
  port: 7788,
  activeGapSeconds: 300,
  modelContextLimits: DEFAULT_CONTEXT_LIMITS,
  groups: [],
  titleExtractors: [],
  enrichers: [],
  parentSources: [],
  showCost: true,
};

let cached: Config | null = null;
let cachedMtime = -1;

/**
 * Load config, re-reading it when the file changes so an edit takes effect without a
 * restart. Callers in the polling loops rely on that.
 */
export function loadConfig(): Config {
  let mtime = 0;
  try {
    mtime = statSync(configPath()).mtimeMs;
  } catch {
    mtime = 0; // no file; fall through with defaults
  }
  if (cached && mtime === cachedMtime) return cached;
  cachedMtime = mtime;

  let user: Partial<Config> = {};
  try {
    user = JSON.parse(readFileSync(configPath(), "utf8")) as Partial<Config>;
  } catch (err) {
    // A missing config file is the normal case. Anything else is worth surfacing.
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.warn(`config: ignoring ${configPath()}: ${String(err)}`);
  }
  cached = {
    ...defaultConfig,
    ...user,
    modelContextLimits: { ...defaultConfig.modelContextLimits, ...(user.modelContextLimits ?? {}) },
  };
  return cached;
}

export function contextLimitFor(model: string | null, cfg: Config): number {
  if (!model) return cfg.modelContextLimits["default"] ?? 200_000;
  if (cfg.modelContextLimits[model] !== undefined) return cfg.modelContextLimits[model]!;
  // Same longest-prefix fallback the price table uses, so a dated snapshot of a known
  // model (claude-opus-5-20260101) inherits its window instead of the default.
  const prefix = Object.keys(cfg.modelContextLimits)
    .filter((id) => id !== "default" && model.startsWith(id))
    .sort((a, b) => b.length - a.length)[0];
  if (prefix) return cfg.modelContextLimits[prefix]!;
  return cfg.modelContextLimits["default"] ?? 200_000;
}
