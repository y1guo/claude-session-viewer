import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../paths.js";
import type { Scale } from "../../shared/deep.js";
import type { DeepDb } from "./store.js";

/** Claude Code compacts this far below the window it is set to: measured at 250k and at 300k (design §13.3). */
const RESERVE = 33_000;
const median = (list: number[]): number => [...list].sort((a, b) => a - b)[list.length >> 1]!;

function setWindow(): number | null {
  try {
    const set = (JSON.parse(readFileSync(join(claudeDir(), "settings.json"), "utf8")) as Record<string, unknown> | null)?.["autoCompactWindow"];
    return typeof set === "number" && set > 2 * RESERVE ? set : null;
  } catch {
    return null;
  }
}

/** The context that fills a row of normal height: as much as a session reaches before it compacts. */
export function scaleOf(db: DeepDb): Scale {
  // How full the context was in the call before each automatic compaction, the latest first.
  const seen = db.prepare(`
    SELECT b.input + b.read + b.w5 + b.w1h FROM call c
    JOIN file ON file.id = c.file_id AND agent_id IS NULL
    JOIN call b ON b.file_id = c.file_id AND b.seq = c.seq - 1
    WHERE c.cause = 'compact' AND NOT EXISTS (SELECT 1 FROM event e WHERE e.file_id = c.file_id AND e.kind = 'compact' AND e.label = 'Compacted on request' AND e.line BETWEEN b.line AND c.line)
    ORDER BY c.ts DESC LIMIT 50`).pluck().all() as number[];
  if (seen.length >= 3) {
    // The last few say where the limit is now. The largest one near it leaves room for all the ordinary ones.
    const usual = median(seen.slice(0, 9));
    return { full: Math.max(...seen.filter((n) => Math.abs(n - usual) <= usual * 0.05)), from: "compactions" };
  }
  const set = setWindow();
  if (set) return { full: set - RESERVE, from: "setting" };
  const largest = db.prepare("SELECT MAX(input + read + w5 + w1h) FROM call JOIN file ON file.id = call.file_id WHERE agent_id IS NULL").pluck().get() as number | null;
  return { full: largest || 1, from: "largest" };
}
