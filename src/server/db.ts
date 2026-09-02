import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Config } from "./config.js";
import type { ParsedRequest } from "./parse.js";
import { costOf } from "./pricing.js";

export type DB = Database.Database;

/** Bumping this drops and rebuilds the index — a full rebuild costs ~15s, so migrations aren't worth writing. */
const SCHEMA_VERSION = 5;

const SCHEMA = `
CREATE TABLE file (
  path          TEXT PRIMARY KEY,
  size          INTEGER NOT NULL,
  mtime         INTEGER NOT NULL,
  bytes_parsed  INTEGER NOT NULL,
  session_id    TEXT,
  agent_id      TEXT,
  last_ts       INTEGER
);

CREATE TABLE request (
  message_id      TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  agent_id        TEXT,
  source_file     TEXT NOT NULL,
  ts              INTEGER NOT NULL,
  model           TEXT,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  cache_read      INTEGER NOT NULL DEFAULT 0,
  cache_creation  INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  thinking_tokens INTEGER NOT NULL DEFAULT 0,
  context_tokens  INTEGER NOT NULL DEFAULT 0,
  stop_reason     TEXT,
  service_tier    TEXT
);
CREATE INDEX request_ts ON request(ts);
CREATE INDEX request_session ON request(session_id, ts);
CREATE INDEX request_file ON request(source_file);

CREATE TABLE session (
  session_id       TEXT PRIMARY KEY,
  file_path        TEXT,
  cwd              TEXT,
  project_group    TEXT,
  git_branch       TEXT,
  cc_version       TEXT,
  entrypoint       TEXT,
  ai_title         TEXT,
  first_prompt     TEXT,
  pr_repository    TEXT,
  pr_number        INTEGER,
  enriched_title   TEXT,
  enrich_key       TEXT,
  enrich_attempted_at INTEGER,
  started_at       INTEGER,
  last_activity_at INTEGER,
  user_turns       INTEGER NOT NULL DEFAULT 0,
  active_seconds   INTEGER NOT NULL DEFAULT 0,
  api_calls        INTEGER NOT NULL DEFAULT 0,
  peak_context     INTEGER NOT NULL DEFAULT 0,
  -- The model of the request that hit peak_context. The context % must be measured
  -- against THAT model's window; the session's model list is unordered, and picking its
  -- first entry lands on markers like "<synthetic>" and silently falls back to the
  -- default 200k limit, reporting a 213k peak as 100% of a 1M window.
  peak_model       TEXT,
  final_context    INTEGER NOT NULL DEFAULT 0,
  output_tokens    INTEGER NOT NULL DEFAULT 0,
  input_tokens     INTEGER NOT NULL DEFAULT 0,
  cache_read       INTEGER NOT NULL DEFAULT 0,
  cache_creation   INTEGER NOT NULL DEFAULT 0,
  models           TEXT NOT NULL DEFAULT '[]',
  rollup_calls     INTEGER NOT NULL DEFAULT 0,
  rollup_peak      INTEGER NOT NULL DEFAULT 0,
  rollup_output    INTEGER NOT NULL DEFAULT 0,
  agent_count      INTEGER NOT NULL DEFAULT 0,
  -- Estimated USD. Stored rather than computed per request so the table can sort on it;
  -- recomputed whenever the price table changes (see indexer.pricingSignature).
  cost_usd         REAL,
  rollup_cost_usd  REAL
);
CREATE INDEX session_last ON session(last_activity_at DESC);
CREATE INDEX session_group ON session(project_group);

CREATE TABLE agent (
  agent_id         TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL,
  parent_agent_id  TEXT,
  spawn_depth      INTEGER NOT NULL DEFAULT 1,
  agent_type       TEXT,
  description      TEXT,
  tool_use_id      TEXT,
  started_at       INTEGER,
  last_activity_at INTEGER,
  api_calls        INTEGER NOT NULL DEFAULT 0,
  peak_context     INTEGER NOT NULL DEFAULT 0,
  output_tokens    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX agent_session ON agent(session_id);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);

-- Prompt lines that recur verbatim across many sessions. Automated harnesses open every
-- session with the same preamble, which makes it useless as a title; this table is how we
-- learn that from the data instead of hardcoding any particular tool's wording.
CREATE TABLE boilerplate (line TEXT PRIMARY KEY, sessions INTEGER NOT NULL);
`;

export function openDb(path: string): DB {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");

  const version = (db.pragma("user_version", { simple: true }) as number) ?? 0;
  if (version !== SCHEMA_VERSION) {
    for (const t of ["file", "request", "session", "agent", "meta", "boilerplate"]) {
      db.exec(`DROP TABLE IF EXISTS ${t}`);
    }
    db.exec(SCHEMA);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }
  return db;
}

export interface FileState {
  path: string;
  size: number;
  mtime: number;
  bytes_parsed: number;
  session_id: string | null;
  agent_id: string | null;
  last_ts: number | null;
}

export function getFileStates(db: DB): Map<string, FileState> {
  const rows = db.prepare("SELECT * FROM file").all() as FileState[];
  return new Map(rows.map((r) => [r.path, r]));
}

export function insertRequests(db: DB, sessionId: string, agentId: string | null, file: string, requests: ParsedRequest[]): void {
  if (requests.length === 0) return;
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO request
      (message_id, session_id, agent_id, source_file, ts, model, input_tokens, cache_read,
       cache_creation, output_tokens, thinking_tokens, context_tokens, stop_reason, service_tier)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  for (const r of requests) {
    stmt.run(
      r.messageId, sessionId, agentId, file, r.ts, r.model,
      r.inputTokens, r.cacheRead, r.cacheCreation, r.outputTokens,
      r.thinkingTokens, r.contextTokens, r.stopReason, r.serviceTier,
    );
  }
}

/** Drop everything derived from a file, for when it is rewritten or disappears. */
export function forgetFile(db: DB, path: string): void {
  db.prepare("DELETE FROM request WHERE source_file = ?").run(path);
  db.prepare("DELETE FROM file WHERE path = ?").run(path);
}

/** Remove a session and everything derived from it, including its subagents. */
export function deleteSession(db: DB, sessionId: string): void {
  db.prepare("DELETE FROM request WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM file WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM agent WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM session WHERE session_id = ?").run(sessionId);
}

export function deleteAgent(db: DB, agentId: string): void {
  db.prepare("DELETE FROM request WHERE agent_id = ?").run(agentId);
  db.prepare("DELETE FROM agent WHERE agent_id = ?").run(agentId);
}

/**
 * Clear the columns that are ACCUMULATED per parse rather than recomputed, for when a
 * transcript is rewritten and must be read from the start. Without this the re-parse adds
 * to stale totals: a 2-turn session rewritten to 1 turn would report 3.
 */
export function resetAccumulators(db: DB, sessionId: string): void {
  db.prepare(
    "UPDATE session SET user_turns = 0, active_seconds = 0, started_at = NULL, last_activity_at = NULL WHERE session_id = ?",
  ).run(sessionId);
}

/**
 * Recompute the aggregate columns for one session from the request table.
 *
 * Start/last-activity only ever WIDEN here: the authoritative bounds come from every
 * record in the transcript (indexer), not just the assistant ones this table holds, so
 * narrowing to the request range would lose activity that produced no API call.
 */
export function recomputeSession(db: DB, sessionId: string, cfg: Config): void {
  const own = db.prepare(`
    SELECT COUNT(*) AS calls, COALESCE(MAX(context_tokens),0) AS peak,
           COALESCE(SUM(output_tokens),0) AS output,
           COALESCE(SUM(input_tokens),0) AS input_sum,
           COALESCE(SUM(cache_read),0) AS cache_read_sum,
           COALESCE(SUM(cache_creation),0) AS cache_creation_sum,
           MIN(ts) AS first_ts, MAX(ts) AS last_ts
    FROM request WHERE session_id = ? AND agent_id IS NULL
  `).get(sessionId) as {
    calls: number; peak: number; output: number;
    input_sum: number; cache_read_sum: number; cache_creation_sum: number;
    first_ts: number | null; last_ts: number | null;
  };

  const roll = db.prepare(`
    SELECT COUNT(*) AS calls, COALESCE(MAX(context_tokens),0) AS peak,
           COALESCE(SUM(output_tokens),0) AS output
    FROM request WHERE session_id = ?
  `).get(sessionId) as { calls: number; peak: number; output: number };

  const peak = db.prepare(`
    SELECT model FROM request
    WHERE session_id = ? AND agent_id IS NULL ORDER BY context_tokens DESC, rowid ASC LIMIT 1
  `).get(sessionId) as { model: string | null } | undefined;

  const finalCtx = db.prepare(`
    SELECT context_tokens FROM request
    WHERE session_id = ? AND agent_id IS NULL ORDER BY ts DESC, rowid DESC LIMIT 1
  `).get(sessionId) as { context_tokens: number } | undefined;

  const models = db.prepare(`
    SELECT DISTINCT model FROM request WHERE session_id = ? AND model IS NOT NULL
  `).all(sessionId) as { model: string }[];

  const agents = db.prepare("SELECT COUNT(*) AS n FROM agent WHERE session_id = ?").get(sessionId) as { n: number };

  // Cost must be summed PER MODEL — a session that ran Sonnet and then Opus priced wholly
  // at either one is wrong — and reported both for the session alone and including its
  // subagents, whose tokens live in separate transcripts entirely.
  //
  // This must price identically to stats.accumulate(), which folds the same numbers live
  // for /api/stats: if the two ever diverge, the table and the Overview disagree about the
  // same sessions. The `ts > 0` filter is here for exactly that reason — stats.ts excludes
  // untimestamped rows, so this must too.
  const priceRows = db.prepare(`
    SELECT model, agent_id IS NULL AS own,
           COALESCE(SUM(input_tokens),0) AS input_tokens,
           COALESCE(SUM(cache_read),0) AS cache_read,
           COALESCE(SUM(cache_creation),0) AS cache_creation,
           COALESCE(SUM(output_tokens),0) AS output_tokens
    FROM request WHERE session_id = ? AND ts > 0 GROUP BY model, own
  `).all(sessionId) as {
    model: string | null; own: number;
    input_tokens: number; cache_read: number; cache_creation: number; output_tokens: number;
  }[];

  let ownCost: number | null = null;
  let rollupCost: number | null = null;
  for (const row of priceRows) {
    const cost = costOf(
      row.model,
      {
        inputTokens: row.input_tokens,
        cacheCreation: row.cache_creation,
        cacheRead: row.cache_read,
        outputTokens: row.output_tokens,
      },
      cfg,
    );
    if (cost === null) continue;
    rollupCost = (rollupCost ?? 0) + cost;
    if (row.own) ownCost = (ownCost ?? 0) + cost;
  }

  db.prepare(`
    UPDATE session SET
      api_calls = ?, peak_context = ?, output_tokens = ?, final_context = ?, peak_model = ?,
      input_tokens = ?, cache_read = ?, cache_creation = ?,
      models = ?, rollup_calls = ?, rollup_peak = ?, rollup_output = ?, agent_count = ?,
      cost_usd = ?, rollup_cost_usd = ?,
      started_at = CASE
        WHEN ? IS NULL THEN started_at
        WHEN started_at IS NULL THEN ?
        ELSE MIN(started_at, ?) END,
      last_activity_at = CASE
        WHEN ? IS NULL THEN last_activity_at
        WHEN last_activity_at IS NULL THEN ?
        ELSE MAX(last_activity_at, ?) END
    WHERE session_id = ?
  `).run(
    own.calls, own.peak, own.output, finalCtx?.context_tokens ?? 0, peak?.model ?? null,
    own.input_sum, own.cache_read_sum, own.cache_creation_sum,
    JSON.stringify(models.map((m) => m.model)),
    roll.calls, roll.peak, roll.output, agents.n,
    ownCost, rollupCost,
    own.first_ts, own.first_ts, own.first_ts,
    own.last_ts, own.last_ts, own.last_ts,
    sessionId,
  );
}

export function recomputeAgent(db: DB, agentId: string): void {
  const agg = db.prepare(`
    SELECT COUNT(*) AS calls, COALESCE(MAX(context_tokens),0) AS peak,
           COALESCE(SUM(output_tokens),0) AS output, MIN(ts) AS first_ts, MAX(ts) AS last_ts
    FROM request WHERE agent_id = ?
  `).get(agentId) as { calls: number; peak: number; output: number; first_ts: number | null; last_ts: number | null };
  db.prepare(`
    UPDATE agent SET api_calls = ?, peak_context = ?, output_tokens = ?,
      started_at = COALESCE(?, started_at), last_activity_at = COALESCE(?, last_activity_at)
    WHERE agent_id = ?
  `).run(agg.calls, agg.peak, agg.output, agg.first_ts, agg.last_ts, agentId);
}

/**
 * Recompute the boilerplate line set: lines that open at least `minSessions` different
 * sessions and at least 1% of them. Both thresholds matter — the count keeps small corpora
 * from flagging a line the user happened to repeat, the ratio keeps large ones honest.
 */
export function recomputeBoilerplate(db: DB, minSessions = 5): void {
  const rows = db.prepare("SELECT first_prompt FROM session WHERE first_prompt IS NOT NULL").all() as {
    first_prompt: string;
  }[];
  const counts = new Map<string, number>();
  for (const row of rows) {
    // Only the opening lines can be preamble; a repeated line deep in a prompt is content.
    const head = row.first_prompt
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .slice(0, 5);
    for (const line of new Set(head)) counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const floor = Math.max(minSessions, Math.ceil(rows.length * 0.01));
  db.prepare("DELETE FROM boilerplate").run();
  const insert = db.prepare("INSERT OR REPLACE INTO boilerplate (line, sessions) VALUES (?,?)");
  for (const [line, n] of counts) {
    if (n >= floor) insert.run(line, n);
  }
}

export function getBoilerplate(db: DB): Set<string> {
  const rows = db.prepare("SELECT line FROM boilerplate").all() as { line: string }[];
  return new Set(rows.map((r) => r.line));
}

export function setMeta(db: DB, key: string, value: string): void {
  db.prepare("INSERT INTO meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

export function getMeta(db: DB, key: string): string | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}
