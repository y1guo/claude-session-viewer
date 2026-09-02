import { execFile } from "node:child_process";
import type { Config, EnricherConfig } from "./config.js";
import type { DB } from "./db.js";

/**
 * Optional title enrichment.
 *
 * Some sessions only identify themselves by an id that means nothing without the tool
 * that issued it. An enricher extracts that id and asks a user-nominated command to
 * resolve it. Everything here is opt-in and best-effort:
 *
 *  - disabled by default, so a fresh install runs no subprocesses and makes no network
 *    calls of any kind;
 *  - a missing binary, a timeout, or a non-zero exit is a skipped enrichment, never an
 *    error and never a blocked index;
 *  - results are cached by extracted id, and FAILURES are recorded too, so a missing
 *    binary doesn't re-spawn hundreds of processes on every pass;
 *  - commands are spawned as argv with no shell, and arguments come only from regex
 *    captures — transcript text is never interpolated into a command line.
 */

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_CONCURRENT = 4;
/** How long before a failed resolution is worth retrying. */
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
/**
 * A captured id goes into a command line as an argument. execFile with argv is safe from
 * shell metacharacters, but a value starting with `-` would still be read as an OPTION by
 * the target command, so keys are restricted to plain identifier characters.
 */
const SAFE_KEY = /^[A-Za-z0-9_.:@][A-Za-z0-9_.:@-]{0,127}$/;

interface Candidate {
  sessionId: string;
  key: string;
  groups: Record<string, string>;
  enricher: EnricherConfig;
}

function pluck(value: unknown, path: string): string | null {
  let current: unknown = value;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object") return null;
    current = (current as Record<string, unknown>)[segment];
  }
  return typeof current === "string" && current.trim() ? current.trim() : null;
}

function runCommand(argv: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const [command, ...args] = argv;
    if (!command) return resolve(null);
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 4 << 20 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(stdout);
    });
  });
}

function candidatesFor(db: DB, cfg: Config): Candidate[] {
  const enabled = cfg.enrichers.filter((e) => e.enabled);
  if (enabled.length === 0) return [];

  const rows = db
    .prepare(
      `SELECT session_id, cwd, first_prompt FROM session
       WHERE enriched_title IS NULL AND first_prompt IS NOT NULL
         AND (enrich_attempted_at IS NULL OR enrich_attempted_at < ?)`,
    )
    .all(Date.now() - RETRY_AFTER_MS) as { session_id: string; cwd: string | null; first_prompt: string }[];

  const out: Candidate[] = [];
  for (const row of rows) {
    for (const enricher of enabled) {
      const needle = enricher.when?.cwdMatches;
      if (needle && !(row.cwd ?? "").includes(needle)) continue;
      let m: RegExpExecArray | null;
      try {
        m = new RegExp(enricher.extract).exec(row.first_prompt);
      } catch {
        continue; // malformed user regex
      }
      if (!m) continue;
      const groups: Record<string, string> = {};
      for (const [name, value] of Object.entries(m.groups ?? {})) {
        if (value !== undefined) groups[name] = value;
      }
      const key = Object.values(groups)[0] ?? m[1];
      if (!key || !SAFE_KEY.test(key)) continue;
      out.push({ sessionId: row.session_id, key, groups, enricher });
      break;
    }
  }
  return out;
}

/**
 * Resolve titles for sessions that don't have one yet. Returns the number of sessions
 * updated. Safe to call repeatedly; already-resolved ids come from the cache.
 */
export async function enrichTitles(db: DB, cfg: Config, limit = 200): Promise<number> {
  const candidates = candidatesFor(db, cfg).slice(0, limit);
  if (candidates.length === 0) return 0;

  // Ids repeat across sessions; resolve each one once.
  const cache = new Map<string, string | null>();
  for (const row of db.prepare("SELECT enrich_key, enriched_title FROM session WHERE enrich_key IS NOT NULL").all() as {
    enrich_key: string;
    enriched_title: string | null;
  }[]) {
    if (row.enriched_title) cache.set(row.enrich_key, row.enriched_title);
  }

  const update = db.prepare(
    "UPDATE session SET enriched_title = ?, enrich_key = ?, enrich_attempted_at = ? WHERE session_id = ?",
  );
  let updated = 0;

  const queue = [...candidates];
  const workers = Array.from({ length: Math.min(MAX_CONCURRENT, queue.length) }, async () => {
    for (;;) {
      const item = queue.shift();
      if (!item) return;

      let title = cache.get(item.key);
      if (title === undefined) {
        // Substitute by capture NAME, with a function replacer so `$&` and friends inside
        // a captured id are inserted literally rather than expanded by String.replace.
        const argv = item.enricher.command.map((part) =>
          part.replace(/\{(\w+)\}/g, (whole, name: string) => item.groups[name] ?? item.key ?? whole),
        );
        const stdout = await runCommand(argv, item.enricher.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        title = null;
        if (stdout) {
          try {
            const json: unknown = JSON.parse(stdout);
            const base = pluck(json, item.enricher.titleFrom);
            const prefix = item.enricher.prefixFrom ? pluck(json, item.enricher.prefixFrom) : null;
            title = base ? (prefix ? `${prefix} · ${base}` : base) : null;
          } catch {
            title = null;
          }
        }
        cache.set(item.key, title);
      }

      // Record the attempt either way: an unresolvable id must not be retried every pass.
      update.run(title, item.key, Date.now(), item.sessionId);
      if (title) updated++;
    }
  });

  await Promise.all(workers);
  return updated;
}
