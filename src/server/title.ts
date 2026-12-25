import type { Config } from "./config.js";
import { autoGroup } from "./group.js";
import { firstSentence, headline, unwrapPrompt } from "./prompt.js";

export interface TitleContext {
  /** Prompt lines seen opening many different sessions; see db.recomputeBoilerplate. */
  boilerplate: Set<string>;
}

export interface TitleInputs {
  /** A name the person gave the session themselves (`/rename`, or the app). */
  customTitle?: string | null;
  /** The name Claude Code's own command gave the session while it was open. */
  claudeName?: string | null;
  /** The title the Claude desktop app shows for the session. */
  desktopTitle?: string | null;
  aiTitle: string | null;
  enrichedTitle: string | null;
  firstPrompt: string | null;
  /** The machine-written prompt that opened the session, if any. */
  introPrompt?: string | null;
  /** The opening prompt then carries the task, and `firstPrompt` is only a later follow-up. */
  startedByCoordinator?: boolean;
  prLink: { repository: string; number: number } | null;
  cwd: string | null;
  sessionId: string;
}

const MAX_LEN = 120;

/** What the desktop app calls a project thread until it has a real title. */
const STOCK_TITLE = "Local session (from a project)";

function tidy(s: string): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  if (oneLine.length <= MAX_LEN) return oneLine;
  const cut = oneLine.slice(0, MAX_LEN - 1);
  // End on a whole word, unless the text has no spaces to end on.
  const space = /\s/.test(oneLine[MAX_LEN - 1]!) ? cut.length : cut.lastIndexOf(" ");
  return `${space > MAX_LEN / 2 ? cut.slice(0, space) : cut}…`;
}

function fill(template: string, m: RegExpExecArray): string {
  return template
    .replace(/\{(\w+)\}/g, (whole, key: string) => m.groups?.[key] ?? whole)
    .replace(/\{0\}/g, m[0]);
}

/**
 * Unwrap machine envelopes and skip learned boilerplate, then take the first line with
 * real content. Bootstrap prompts for automated sessions are often several identical
 * preamble lines followed by the part that actually differs.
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
  const line = headline(unwrapPrompt(prompt), ctx.boilerplate);
  return line ? tidy(firstSentence(line)) : null;
}

/**
 * Title ladder (design §5). Every rung except the enricher and the configured extractors
 * works with no configuration at all, so a zero-config install still labels every session.
 */
export function titleFor(inputs: TitleInputs, cfg: Config, ctx: TitleContext = { boilerplate: new Set() }): string {
  if (inputs.customTitle) return tidy(inputs.customTitle);
  // The command also repeats the generated title, which has its own place below.
  if (inputs.claudeName && inputs.claudeName !== STOCK_TITLE && inputs.claudeName !== inputs.aiTitle) return tidy(inputs.claudeName);
  if (inputs.desktopTitle && inputs.desktopTitle !== STOCK_TITLE) return tidy(inputs.desktopTitle);
  if (inputs.enrichedTitle) return tidy(inputs.enrichedTitle);
  if (inputs.aiTitle && inputs.aiTitle !== STOCK_TITLE) return tidy(inputs.aiTitle);
  const prompts = [inputs.firstPrompt, inputs.introPrompt];
  if (inputs.startedByCoordinator) prompts.reverse();
  for (const prompt of prompts) {
    const title = prompt ? fromPrompt(prompt, cfg, ctx) : null;
    if (title) return title;
  }
  if (inputs.prLink) return `${inputs.prLink.repository}#${inputs.prLink.number}`;
  // Same "deepest meaningful segment" rule the grouping uses, so the two never disagree.
  if (inputs.cwd) return autoGroup(inputs.cwd);
  return inputs.sessionId.slice(0, 8);
}
