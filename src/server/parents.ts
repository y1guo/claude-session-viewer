import { pluck, runCommand } from "./command.js";
import type { Config, ParentSourceConfig } from "./config.js";
import type { DB } from "./db.js";

/**
 * Parents known to the tool that started a session.
 *
 * Claude Code does not always write down which session started another. A tool that runs
 * sessions may know, so the user can name a command that lists its runs as JSON. Like the
 * enrichers this is opt-in and best-effort: when the tool is missing, stopped or too old,
 * the parents it named before stay and nothing else changes.
 */

const DEFAULT_TIMEOUT_MS = 15_000;
/** A tool may list every run it ever made. */
const MAX_OUTPUT = 64 << 20;
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The last failure of each source, so that a stopped tool is logged once and not every minute. */
const failures = new Map<string, string>();

/**
 * The parent of each listed session, by session id. Null when it has none.
 *
 * Several runs can go on in one session, and only the earliest one started it. A later one
 * may even have been caused by the session's own child, which would make a circle.
 */
export function parentsIn(runs: unknown[], source: ParentSourceConfig): Map<string, string | null> {
  const earliest = new Map<string, { at: number; parent: string | null }>();
  for (const run of runs) {
    if (Object.entries(source.where ?? {}).some(([path, wanted]) => pluck(run, path) !== wanted)) continue;
    const session = pluck(run, source.sessionFrom);
    const at = Date.parse(pluck(run, source.timeFrom) ?? "");
    if (!session || !SESSION_ID.test(session) || Number.isNaN(at)) continue;
    const known = earliest.get(session);
    if (!known || at < known.at) earliest.set(session, { at, parent: pluck(run, source.parentFrom) });
  }
  return new Map(
    [...earliest].map(([session, { parent }]) => [session, parent && SESSION_ID.test(parent) && parent !== session ? parent : null]),
  );
}

async function readSource(source: ParentSourceConfig): Promise<Map<string, string | null>> {
  const result = await runCommand(source.command, {
    timeoutMs: source.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    env: source.env,
    maxBuffer: MAX_OUTPUT,
  });
  if ("error" in result) throw new Error(result.error);
  let runs: unknown;
  try {
    runs = JSON.parse(result.stdout);
  } catch {
    // The parser's own message quotes the output, which can hold private titles.
    throw new Error("the output is not JSON");
  }
  if (!Array.isArray(runs)) throw new Error("the output is not a JSON array");
  return parentsIn(runs, source);
}

/** Ask every enabled source and remember what it says. */
export async function fetchParents(db: DB, cfg: Config): Promise<void> {
  const remember = db.prepare(
    "INSERT INTO reported_parent (session_id, parent_id) VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET parent_id = excluded.parent_id",
  );
  for (const source of cfg.parentSources.filter((s) => s.enabled)) {
    try {
      const parents = await readSource(source);
      db.transaction(() => {
        for (const [session, parent] of parents) remember.run(session, parent);
      })();
      if (failures.delete(source.name)) console.log(`parent source ${source.name}: working again`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (failures.get(source.name) !== reason) console.warn(`parent source ${source.name}: ${reason}`);
      failures.set(source.name, reason);
    }
  }
}

/** Bring indexed sessions whose own transcript names no parent up to date. Returns how many changed. */
export function applyParents(db: DB): number {
  return db
    .prepare(
      `UPDATE session SET parent_session_id = r.parent_id
         FROM reported_parent r WHERE r.session_id = session.session_id
          AND session.transcript_parent_id IS NULL AND session.parent_session_id IS NOT r.parent_id`,
    )
    .run().changes;
}
