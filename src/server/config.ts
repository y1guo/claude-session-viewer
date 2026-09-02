import { readFileSync, statSync } from "node:fs";
import { configPath } from "./paths.js";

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
  /** argv, NOT a shell string. Placeholders `{name}` come from `extract` captures. */
  command: string[];
  /** Dotted path into the command's JSON stdout, e.g. "title" or "issue.title". */
  titleFrom: string;
  /** Optional field used as a prefix, e.g. "identifier" -> "YIG-1965 · <title>". */
  prefixFrom?: string;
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
  /** Override or extend the built-in price table (USD per million tokens). */
  modelPricing?: Record<string, { input: number; output: number }>;
  /** Hide cost entirely — useful on a subscription, where list prices mean little. */
  showCost?: boolean;
}

/**
 * Defaults are deliberately workflow-agnostic: no user's paths, no knowledge of any
 * particular tool. A zero-config install must still produce a usable table.
 */
export const defaultConfig: Config = {
  port: 7788,
  activeGapSeconds: 300,
  modelContextLimits: { default: 200_000 },
  groups: [],
  titleExtractors: [],
  enrichers: [],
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
  if (model && cfg.modelContextLimits[model] !== undefined) return cfg.modelContextLimits[model]!;
  return cfg.modelContextLimits["default"] ?? 200_000;
}
