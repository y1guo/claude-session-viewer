import type { loadConfig } from "../config.js";
import type { DB } from "../db.js";
import { costPartsOf } from "../pricing.js";
import type { CauseSplit, RebuildCause } from "../../shared/deep.js";
import type { DeepDb } from "./store.js";

export type Config = ReturnType<typeof loadConfig>;

export interface FileRow { id: number; path: string; session_id: string; agent_id: string | null; size: number; mtime: number; lines: number }
export interface CallDbRow {
  file_id: number; seq: number; message_id: string; line: number; last_line: number; req: number | null; start: number | null; ts: number; end: number;
  model: string | null; effort: string | null; input: number; read: number; w5: number; w1h: number; output: number; thinking: number;
  speed: string | null; geo: string | null; web: number; sizes: string; cause: RebuildCause | null; gap: number; say: string | null;
}

/** What a call sent and what it cost, without the long columns. */
export type CallUse = Pick<CallDbRow, "file_id" | "seq" | "message_id" | "model" | "input" | "read" | "w5" | "w1h" | "output" | "speed" | "geo" | "web" | "cause">;

export const contextOf = (c: CallUse): number => c.input + c.read + c.w5 + c.w1h;
export const addSplit = (a: CauseSplit, b: CauseSplit): void => {
  for (let i = 0; i < 4; i++) a[i]! += b[i]!;
};
export const sum = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);

/** Divide an exact total in proportion to `sizes`, so that the parts add up to it. */
export function divide(total: number, sizes: number[]): number[] {
  const all = sum(sizes);
  if (!all) return sizes.map(() => 0);
  const out = sizes.map((s) => Math.round((s / all) * total));
  const widest = out.indexOf(Math.max(...out));
  out[widest]! += total - sum(out);
  return out;
}

/** Tokens this call sent again only because the cache no longer held them: never more than the cache had lost. */
export const redoOf = (c: { cause: RebuildCause | null; input: number; read: number; w5: number; w1h: number }, before: number): number =>
  // After a compaction the text is new: a summary replaced what the cache held.
  c.cause && c.cause !== "compact" ? Math.min(Math.max(0, before - c.read), c.input + c.w5 + c.w1h) : 0;

/** What one call's price went to. The four amounts add up to `costOf` (design §5). */
export function splitCost(c: CallUse, redo: number, cfg: Config): CauseSplit | null {
  const p = costPartsOf(
    { model: c.model, inputTokens: c.input, cacheCreation5m: c.w5, cacheCreation1h: c.w1h, cacheRead: c.read, outputTokens: c.output, speed: c.speed, inferenceGeo: c.geo, webSearchRequests: c.web },
    cfg,
  );
  if (!p) return null;
  const sent = c.input + c.w5 + c.w1h;
  const again = sent ? (p.input + p.write) * (redo / sent) : 0;
  return [p.read, p.input + p.write - again, p.output + p.search, again];
}

/**
 * USD per token of the setup in one call. The setup comes first in every request, so what was
 * read from the cache covers it before anything else.
 */
export function setupPrice(c: CallDbRow, split: CauseSplit, setupTokens: number): number {
  const sent = c.input + c.w5 + c.w1h;
  const cached = setupTokens ? Math.min(1, c.read / setupTokens) : 0;
  return (c.read ? (split[0] / c.read) * cached : 0) + (sent ? ((split[1] + split[3]) / sent) * (1 - cached) : 0);
}

/**
 * Calls that are copies: a forked transcript repeats its parent's calls, but each was made,
 * and paid for, once. The sessions list has already settled whose they are, so it decides.
 */
export function copies(db: DeepDb, index: DB): (r: { file_id: number; message_id: string }) => boolean {
  const rows = db.prepare(`SELECT c.message_id AS id, c.file_id AS file, file.path AS path FROM call c JOIN file ON file.id = c.file_id
    WHERE c.message_id IN (SELECT message_id FROM call GROUP BY message_id HAVING COUNT(*) > 1) ORDER BY c.file_id`).all() as { id: string; file: number; path: string }[];
  const ownerPath = index.prepare("SELECT source_file FROM request WHERE message_id = ?").pluck();
  const owner = new Map<string, number>();
  for (const r of rows) if (!owner.has(r.id) || ownerPath.get(r.id) === r.path) owner.set(r.id, r.file);
  return (r) => (owner.get(r.message_id) ?? r.file_id) !== r.file_id;
}

export const localDay = (ts: number): number => new Date(ts).setHours(0, 0, 0, 0);
