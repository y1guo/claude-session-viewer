import { execFile } from "node:child_process";
import type { Config, EnricherConfig } from "./config.js";
import type { FailingLookup } from "../shared/types.js";
import { getMeta, setMeta, type DB } from "./db.js";

/**
 * Optional title enrichment.
 *
 * Some sessions only identify themselves by an id that means nothing without the tool
 * that issued it. An enricher extracts that id and asks a user-nominated command to
 * resolve it. Everything here is opt-in and best-effort:
 *
 *  - disabled by default, so a fresh install runs no enricher and makes no network
 *    calls of any kind;
 *  - a missing binary, a timeout, or a non-zero exit is a skipped enrichment, never an
 *    error and never a blocked index;
 *  - results are cached by extracted id, and FAILURES are recorded too, so a missing
 *    binary doesn't re-spawn hundreds of processes on every pass;
 *  - what failed is written to the log, once for each pass and enricher;
 *  - commands are spawned as argv with no shell, and arguments come only from regex
 *    captures — transcript text is never interpolated into a command line.
 */

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_CONCURRENT = 4;
const MAX_PER_PASS = 200;
/** How long before a failed resolution is worth retrying. */
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
/** The same when the command itself is failing, for example until someone logs in again. */
const RETRY_BROKEN_MS = 60 * 60 * 1000;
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

/** What the command answered, or why there is no answer. */
type Answer = { title: string } | { problem: string };

function runCommand(argv: string[], timeoutMs: number): Promise<{ stdout: string } | { problem: string }> {
  return new Promise((resolve) => {
    const [command, ...args] = argv;
    if (!command) return resolve({ problem: "it has no command" });
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout });
      if (typeof err.code === "string") return resolve({ problem: `${command} could not be run (${err.code})` });
      if (err.killed) return resolve({ problem: `${command} did not answer within ${timeoutMs} ms` });
      const said = stderr.trim().split("\n")[0]!.slice(0, 200);
      resolve({ problem: `${command} ended with code ${err.code}${said ? `: ${said}` : ""}` });
    });
  });
}

async function lookUp({ enricher, groups, key }: Candidate): Promise<Answer> {
  // Substitute by capture NAME, with a function replacer so `$&` and friends inside
  // a captured id are inserted literally rather than expanded by String.replace.
  const argv = enricher.command.map((part) => part.replace(/\{(\w+)\}/g, (_, name: string) => groups[name] ?? key));
  const answer = await runCommand(argv, enricher.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if ("problem" in answer) return answer;
  let json: unknown;
  try {
    json = JSON.parse(answer.stdout);
  } catch {
    return { problem: "the answer is not JSON" };
  }
  const base = pluck(json, enricher.titleFrom);
  if (!base) return { problem: `the answer has no text in "${enricher.titleFrom}"` };
  const prefix = enricher.prefixFrom ? pluck(json, enricher.prefixFrom) : null;
  return { title: prefix ? `${prefix} · ${base}` : base };
}

interface PromptRow {
  session_id: string;
  cwd: string | null;
  first_prompt: string;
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
    .all(Date.now() - RETRY_AFTER_MS) as PromptRow[];
  return matching(rows, enabled);
}

/**
 * Whether the command still answers for the id it resolved last. It tells a broken command
 * from ids that will never resolve, such as deleted issues.
 */
async function stillWorks(db: DB, enricher: EnricherConfig): Promise<boolean> {
  const rows = db
    .prepare(
      `SELECT session_id, cwd, first_prompt FROM session
       WHERE enriched_title IS NOT NULL AND first_prompt IS NOT NULL ORDER BY enrich_attempted_at DESC`,
    )
    .all() as PromptRow[];
  const known = matching(rows, [enricher])[0];
  return known !== undefined && "title" in (await lookUp(known));
}

function matching(rows: PromptRow[], enrichers: EnricherConfig[]): Candidate[] {
  const out: Candidate[] = [];
  for (const row of rows) {
    for (const enricher of enrichers) {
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
export async function enrichTitles(db: DB, cfg: Config): Promise<number> {
  const candidates = candidatesFor(db, cfg).slice(0, MAX_PER_PASS);
  if (candidates.length === 0) return 0;

  // Ids repeat across sessions; resolve each one once.
  const cache = new Map<string, Answer>();
  for (const row of db.prepare("SELECT enrich_key, enriched_title FROM session WHERE enrich_key IS NOT NULL").all() as {
    enrich_key: string;
    enriched_title: string | null;
  }[]) {
    if (row.enriched_title) cache.set(row.enrich_key, { title: row.enriched_title });
  }

  const update = db.prepare(
    "UPDATE session SET enriched_title = ?, enrich_key = ?, enrich_attempted_at = ? WHERE session_id = ?",
  );
  let updated = 0;
  const failed: { item: Candidate; problem: string }[] = [];
  const working = new Set<EnricherConfig>();

  const queue = [...candidates];
  const workers = Array.from({ length: Math.min(MAX_CONCURRENT, queue.length) }, async () => {
    for (;;) {
      const item = queue.shift();
      if (!item) return;

      let answer = cache.get(item.key);
      if (!answer) {
        answer = await lookUp(item);
        cache.set(item.key, answer);
        if ("title" in answer) working.add(item.enricher);
      }
      if ("title" in answer) {
        update.run(answer.title, item.key, Date.now(), item.sessionId);
        updated++;
      } else {
        failed.push({ item, problem: answer.problem });
      }
    }
  });

  await Promise.all(workers);

  const failing = readFailing(db);
  for (const enricher of working) delete failing[enricher.name];
  // Record failures too: an unresolvable id must not be retried every pass.
  for (const enricher of new Set(failed.map((f) => f.item.enricher))) {
    const mine = failed.filter((f) => f.item.enricher === enricher);
    const works = working.has(enricher) || (await stillWorks(db, enricher));
    // A time in the past, so that a broken command is tried again sooner than a single id.
    if (!works) failing[enricher.name] = { name: enricher.name, sessions: mine.length, problem: mine[0]!.problem, at: Date.now() };
    else delete failing[enricher.name];
    const at = works ? Date.now() : Date.now() - RETRY_AFTER_MS + RETRY_BROKEN_MS;
    for (const { item } of mine) update.run(null, item.key, at, item.sessionId);
    const tried = candidates.filter((c) => c.enricher === enricher).length;
    console.error(`enricher "${enricher.name}": no title for ${mine.length} of ${tried} sessions; the first: ${mine[0]!.problem}`);
  }
  setMeta(db, FAILING, JSON.stringify(failing));
  return updated;
}

const FAILING = "failingLookups";
const readFailing = (db: DB): Record<string, FailingLookup> => JSON.parse(getMeta(db, FAILING) ?? "{}") as Record<string, FailingLookup>;

/** What the enrichers that are switched on are failing with. They are tried every hour, so an old entry means nothing is left to look up. */
export function failingLookups(db: DB, cfg: Config): FailingLookup[] {
  const failing = readFailing(db);
  return cfg.enrichers.flatMap((e) => (e.enabled && failing[e.name]) || []).filter((f) => f.at > Date.now() - RETRY_AFTER_MS);
}
