import type { CauseKey, CauseSplit, LayerKey, RebuildCause, SetupItem } from "../shared/deep.js";
import type { SessionRow } from "../shared/types.js";

export { clock, plural, relative, tokens, usd } from "../web/format.js";

export const sum = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);
export const exact = (n: number): string => Math.round(n).toLocaleString();

export function span(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.round(s)} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.round(h / 24)} days`;
}

export function bytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}

/** What someone searches for: every word has to be there, wherever it stands. */
export const wordsOf = (text: string): string[] => text.toLowerCase().split(/\s+/).filter(Boolean);
export const hasWords = (text: string, words: string[]): boolean => words.every((w) => text.toLowerCase().includes(w));

export const dayName = (ts: number): string => new Date(ts).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
/** A day and a time without seconds. */
export const dayTime = (ts: number): string => new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const moment = (ts: number): string => new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** "claude-opus-4-8-20260101" as "Opus 4.8". */
export function modelName(id: string | null): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id ?? "");
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}` : (id ?? "Unknown model");
}

export const STATE: Record<SessionRow["live"], { name: string; className: string; what: string }> = {
  busy: { name: "Working", className: "working", what: "Claude is busy, or waits for you to allow something. Claude Code does not record which." },
  idle: { name: "Your turn", className: "waiting", what: "Claude has finished and the session is open." },
  running: { name: "Open", className: "open", what: "A program runs this session, for example through the Agent SDK." },
  recent: { name: "Active recently", className: "open", what: "Something was written in the last five minutes, but Claude Code does not list the session as open." },
  ended: { name: "Closed", className: "", what: "No longer open. It can still be resumed." },
};

export const LAYER: { key: LayerKey; name: string; what: string }[] = [
  { key: "sys", name: "Claude Code’s instructions", what: "The text that Claude Code puts before every conversation." },
  { key: "tools", name: "Tool definitions", what: "The description of each tool Claude may use, also those of MCP servers." },
  { key: "rules", name: "Rules, skills and reminders", what: "CLAUDE.md files, skills, and what Claude Code adds by itself along the way." },
  { key: "you", name: "Your messages", what: "What you sent, with images. Also what a program sent in your place, such as the report of a background task." },
  { key: "claude", name: "Claude’s own output", what: "Its earlier replies, thinking and tool calls, sent back to it, and the summary after a compaction." },
  { key: "res", name: "Tool results", what: "What the tools returned: files, command output, web pages." },
];

export const CAUSE: Record<CauseKey, { name: string; what: string }> = {
  carry: { name: "Carrying", what: "Reading the whole conversation again, from the cache, on every call" },
  fresh: { name: "New material", what: "Taking in setup, files, output and messages for the first time" },
  out: { name: "Writing", what: "Claude’s replies, thinking and tool calls" },
  redo: { name: "Rebuilding", what: "Paying again for text the cache had held and lost" },
};

/** Why a call was expensive to send is an interpretation; without it, what was sent is just new. */
export const plainSplit = ([carry, fresh, out, redo]: CauseSplit): CauseSplit => [carry, fresh + redo, out, 0];

/** "mcp__maps__find" as "maps: find". */
export const toolName = (name: string): string => name.replace(/^mcp__(.+?)__/, "$1: ");

/** Part of Claude Code itself; nobody can take these out. */
export const isBuiltIn = (i: SetupItem): boolean => i.layer === "sys" || i.id === "tools:";
/** Used in at most one transcript in twenty, over enough of them to tell. */
export const hardlyUsed = (i: SetupItem): boolean => !isBuiltIn(i) && i.used !== null && i.loaded >= 5 && i.used / i.loaded <= 0.05;

export const REBUILD: Record<RebuildCause, string> = {
  compact: "Compacted",
  model: "Model changed",
  setup: "Setup changed",
  hour: "Long pause",
  pause: "Pause",
  other: "Cache lost",
};
