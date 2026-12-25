import Database from "better-sqlite3";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Config } from "./config.js";
import type { ParsedApiError, ParsedRequest } from "./parse.js";
import { costOf } from "./pricing.js";

export type DB = Database.Database;

/** Bumping this drops and rebuilds the index — a full rebuild costs ~15s, so migrations aren't worth writing. */
const SCHEMA_VERSION = 13;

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
  cache_creation_5m INTEGER NOT NULL DEFAULT 0,
  cache_creation_1h INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  thinking_tokens INTEGER NOT NULL DEFAULT 0,
  context_tokens  INTEGER NOT NULL DEFAULT 0,
  stop_reason     TEXT,
  service_tier    TEXT,
  speed           TEXT,
  inference_geo   TEXT,
  web_search_requests INTEGER NOT NULL DEFAULT 0,
  effort          TEXT,
  -- Estimated USD for this one response; null when the model has no known price. Priced
  -- per request because cache TTL, speed and inference geography all vary per request.
  -- Re-priced whenever the price table changes (see indexer.pricingSignature).
  cost_usd        REAL
);
CREATE INDEX request_ts ON request(ts);
CREATE INDEX request_session ON request(session_id, ts);
CREATE INDEX request_file ON request(source_file);

-- One row per prompt counted in session.user_turns, so a replayed one counts once.
CREATE TABLE turn (
  session_id TEXT NOT NULL,
  uuid       TEXT NOT NULL,
  PRIMARY KEY (session_id, uuid)
) WITHOUT ROWID;

-- Errors Claude Code showed in place of a response (session limit, expired auth, 529…).
-- Not requests: they have no usage and must not count as calls.
CREATE TABLE api_error (
  message_id  TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  agent_id    TEXT,
  source_file TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  text        TEXT NOT NULL
);
CREATE INDEX api_error_session ON api_error(session_id, ts);
CREATE INDEX api_error_file ON api_error(source_file);

CREATE TABLE session (
  session_id       TEXT PRIMARY KEY,
  file_path        TEXT,
  cwd              TEXT,
  project_group    TEXT,
  git_branch       TEXT,
  cc_version       TEXT,
  entrypoint       TEXT,
  ai_title         TEXT,
  custom_title     TEXT,
  claude_name      TEXT, -- names.ts
  desktop_title    TEXT,
  first_prompt     TEXT,
  intro_prompt     TEXT,
  -- Recorded links only (design §12); a session with neither has no known origin.
  parent_session_id TEXT,
  coordinator_id   TEXT,
  project_id       TEXT,
  project_name     TEXT,
  pr_repository    TEXT,
  pr_number        INTEGER,
  enriched_title   TEXT,
  enrich_key       TEXT,
  enrich_attempted_at INTEGER,
  started_at       INTEGER,
  last_activity_at INTEGER,
  user_turns       INTEGER NOT NULL DEFAULT 0,
  active_seconds   REAL NOT NULL DEFAULT 0, -- added to every few seconds while live; rounded only when read
  api_calls        INTEGER NOT NULL DEFAULT 0,
  peak_context     INTEGER NOT NULL DEFAULT 0,
  -- The model of the request that hit peak_context. The context % must be measured
  -- against THAT model's window; the session's model list is unordered, and its first
  -- entry may have no known window and silently fall back to the default 200k limit,
  -- reporting a 213k peak as 100% of a 1M window.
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
  -- Estimated USD: request.cost_usd summed, stored here so the table can sort on it.
  cost_usd         REAL,
  rollup_cost_usd  REAL
);
CREATE INDEX session_last ON session(last_activity_at DESC);
CREATE INDEX session_group ON session(project_group);
CREATE INDEX session_parent ON session(parent_session_id);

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

/** Open a database that only this user can read. */
export function openFile(path: string): DB {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  // It holds prompt text, which ~/.claude keeps private to the user. SQLite gives new side
  // files the mode of the database; ones left by an older version need it set.
  for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) chmodSync(file, 0o600);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  return db;
}

export function openDb(path: string): DB {
  const db = openFile(path);
  const version = (db.pragma("user_version", { simple: true }) as number) ?? 0;
  if (version !== SCHEMA_VERSION) {
    carryTitles(db);
    for (const t of ["file", "request", "turn", "api_error", "session", "agent", "meta", "boilerplate"]) {
      db.exec(`DROP TABLE IF EXISTS ${t}`);
    }
    db.exec(SCHEMA);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }
  return db;
}

const APP_TITLES = ["claude_name", "desktop_title"];

/**
 * These titles do not come from the transcripts, so a rebuild must not discard them: the
 * service may be slow, the app's file gone and the session closed. They wait in their own
 * tables until the index has its sessions back.
 */
function carryTitles(db: DB): void {
  const columns = (db.pragma("table_info(session)") as { name: string }[]).map((c) => c.name);
  for (const column of APP_TITLES.filter((c) => columns.includes(c))) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS carried_${column} (session_id TEXT PRIMARY KEY, title TEXT);
      INSERT OR REPLACE INTO carried_${column}
        SELECT session_id, ${column} FROM session WHERE ${column} IS NOT NULL;
    `);
  }
  if (!["enriched_title", "enrich_key", "enrich_attempted_at"].every((c) => columns.includes(c))) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS carried_enrichment (session_id TEXT PRIMARY KEY, title TEXT, key TEXT, attempted_at INTEGER);
    INSERT OR REPLACE INTO carried_enrichment
      SELECT session_id, enriched_title, enrich_key, enrich_attempted_at FROM session WHERE enrich_attempted_at IS NOT NULL;
  `);
}

export function restoreTitles(db: DB): void {
  const waiting = (table: string): boolean =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  if (waiting("carried_enrichment")) {
    db.exec(`
      UPDATE session SET enriched_title = c.title, enrich_key = c.key, enrich_attempted_at = c.attempted_at
        FROM carried_enrichment c WHERE c.session_id = session.session_id AND session.enrich_attempted_at IS NULL;
      DROP TABLE carried_enrichment;
    `);
  }
  for (const column of APP_TITLES.filter((c) => waiting(`carried_${c}`))) {
    db.exec(`
      UPDATE session SET ${column} = c.title
        FROM carried_${column} c WHERE c.session_id = session.session_id AND session.${column} IS NULL;
      DROP TABLE carried_${column};
    `);
  }
}

/** Rows of `session` by id, read in chunks because SQLite caps bound parameters. */
export function sessionsById<T>(db: DB, columns: string, ids: string[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const slice = ids.slice(i, i + 500);
    out.push(...(db.prepare(`SELECT ${columns} FROM session WHERE session_id IN (${slice.map(() => "?").join(",")})`).all(...slice) as T[]));
  }
  return out;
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

export function insertRequests(
  db: DB,
  sessionId: string,
  agentId: string | null,
  file: string,
  requests: ParsedRequest[],
  cfg: Config,
): void {
  if (requests.length === 0) return;
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO request
      (message_id, session_id, agent_id, source_file, ts, model, input_tokens, cache_read,
       cache_creation, cache_creation_5m, cache_creation_1h, output_tokens, thinking_tokens,
       context_tokens, stop_reason, service_tier, speed, inference_geo, web_search_requests,
       effort, cost_usd)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  for (const r of requests) {
    stmt.run(
      r.messageId, sessionId, agentId, file, r.ts, r.model,
      r.inputTokens, r.cacheRead, r.cacheCreation, r.cacheCreation5m, r.cacheCreation1h,
      r.outputTokens, r.thinkingTokens, r.contextTokens, r.stopReason, r.serviceTier,
      r.speed, r.inferenceGeo, r.webSearchRequests, r.effort, costOf(r, cfg),
    );
  }
}

/** Re-price every stored request, for when the price table or formula changed. */
export function repriceRequests(db: DB, cfg: Config): void {
  const rows = db
    .prepare(`
      SELECT rowid, model, input_tokens, cache_read, cache_creation_5m, cache_creation_1h,
             output_tokens, speed, inference_geo, web_search_requests
      FROM request
    `)
    .all() as {
    rowid: number; model: string | null; input_tokens: number; cache_read: number;
    cache_creation_5m: number; cache_creation_1h: number; output_tokens: number;
    speed: string | null; inference_geo: string | null; web_search_requests: number;
  }[];
  const update = db.prepare("UPDATE request SET cost_usd = ? WHERE rowid = ?");
  for (const r of rows) {
    const cost = costOf(
      {
        model: r.model,
        inputTokens: r.input_tokens,
        cacheCreation5m: r.cache_creation_5m,
        cacheCreation1h: r.cache_creation_1h,
        cacheRead: r.cache_read,
        outputTokens: r.output_tokens,
        speed: r.speed,
        inferenceGeo: r.inference_geo,
        webSearchRequests: r.web_search_requests,
      },
      cfg,
    );
    update.run(cost, r.rowid);
  }
}

export function insertApiErrors(db: DB, sessionId: string, agentId: string | null, file: string, errors: ParsedApiError[]): void {
  if (errors.length === 0) return;
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO api_error (message_id, session_id, agent_id, source_file, ts, text) VALUES (?,?,?,?,?,?)",
  );
  for (const e of errors) stmt.run(e.messageId, sessionId, agentId, file, e.ts, e.text);
}

/** Drop everything derived from a file, for when it is rewritten or disappears. */
export function forgetFile(db: DB, path: string): void {
  db.prepare("DELETE FROM request WHERE source_file = ?").run(path);
  db.prepare("DELETE FROM api_error WHERE source_file = ?").run(path);
  db.prepare("DELETE FROM file WHERE path = ?").run(path);
}

/** Remove a session and everything derived from it, including its subagents. */
export function deleteSession(db: DB, sessionId: string): void {
  db.prepare("DELETE FROM request WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM turn WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM api_error WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM file WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM agent WHERE session_id = ?").run(sessionId);
  db.prepare("DELETE FROM session WHERE session_id = ?").run(sessionId);
}

export function deleteAgent(db: DB, agentId: string): void {
  db.prepare("DELETE FROM request WHERE agent_id = ?").run(agentId);
  db.prepare("DELETE FROM api_error WHERE agent_id = ?").run(agentId);
  db.prepare("DELETE FROM agent WHERE agent_id = ?").run(agentId);
}

/**
 * Clear the columns that are ACCUMULATED per parse rather than recomputed, for when a
 * transcript is rewritten and must be read from the start. Without this the re-parse adds
 * to stale totals: a 2-turn session rewritten to 1 turn would report 3.
 */
export function resetAccumulators(db: DB, sessionId: string): void {
  db.prepare("DELETE FROM turn WHERE session_id = ?").run(sessionId);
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
export function recomputeSession(db: DB, sessionId: string): void {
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

  // Reported both for the session alone and including its subagents, whose tokens live in
  // separate transcripts entirely. SUM over only-null costs stays null: unpriced, not free.
  //
  // The `ts > 0` filter must match stats.ts and the per-agent breakdown in routes.ts, which
  // exclude untimestamped rows: if they diverge, the table, Insights and the detail
  // panel disagree about the same sessions.
  const cost = db.prepare(`
    SELECT SUM(CASE WHEN agent_id IS NULL THEN cost_usd END) AS own, SUM(cost_usd) AS rollup
    FROM request WHERE session_id = ? AND ts > 0
  `).get(sessionId) as { own: number | null; rollup: number | null };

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
    cost.own, cost.rollup,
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
