import type { Config } from "./config.js";
import { autoGroup } from "./group.js";

export interface TitleContext {
  /** Prompt lines seen opening many different sessions; see db.recomputeBoilerplate. */
  boilerplate: Set<string>;
}

export interface TitleInputs {
  aiTitle: string | null;
  enrichedTitle: string | null;
  firstPrompt: string | null;
  prLink: { repository: string; number: number } | null;
  cwd: string | null;
  sessionId: string;
}

const MAX_LEN = 120;

function tidy(s: string): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_LEN ? `${oneLine.slice(0, MAX_LEN - 1)}…` : oneLine;
}

function fill(template: string, m: RegExpExecArray): string {
  return template
    .replace(/\{(\w+)\}/g, (whole, key: string) => m.groups?.[key] ?? whole)
    .replace(/\{0\}/g, m[0]);
}

/**
 * Strip configured boilerplate, then take the first line with real content. Bootstrap
 * prompts for automated sessions are often several identical preamble lines followed by
 * the part that actually differs.
 */
function fromPrompt(prompt: string, cfg: Config, ctx: TitleContext): string | null {
  for (const extractor of cfg.titleExtractors) {
    try {
      const m = new RegExp(extractor.pattern).exec(prompt);
      if (m) return tidy(fill(extractor.template, m));
    } catch {
      // ignore malformed extractor
    }
  }
  // Skip lines that open many other sessions too: an automated harness's preamble is
  // identical everywhere, so it cannot distinguish this session from any other.
  const line = prompt
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !ctx.boilerplate.has(l));
  return line ? tidy(line) : null;
}

/**
 * Title ladder (design §5). Every rung except the enricher and the configured extractors
 * works with no configuration at all, so a zero-config install still labels every session.
 */
export function titleFor(inputs: TitleInputs, cfg: Config, ctx: TitleContext = { boilerplate: new Set() }): string {
  if (inputs.enrichedTitle) return tidy(inputs.enrichedTitle);
  if (inputs.aiTitle) return tidy(inputs.aiTitle);
  if (inputs.firstPrompt) {
    const t = fromPrompt(inputs.firstPrompt, cfg, ctx);
    if (t) return t;
  }
  if (inputs.prLink) return `${inputs.prLink.repository}#${inputs.prLink.number}`;
  // Same "deepest meaningful segment" rule the grouping uses, so the two never disagree.
  if (inputs.cwd) return autoGroup(inputs.cwd);
  return inputs.sessionId.slice(0, 8);
}
