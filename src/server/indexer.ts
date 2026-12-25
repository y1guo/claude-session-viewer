import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import type { Config } from "./config.js";
import { loadConfig } from "./config.js";
import { groupFor } from "./group.js";
import { parseFile } from "./parse.js";
import { projectsDir } from "./paths.js";
import {
  CACHE_READ_MULTIPLIER,
  CACHE_WRITE_1H_MULTIPLIER,
  CACHE_WRITE_5M_MULTIPLIER,
  pricingTable,
  PRICING_REVISION,
  US_INFERENCE_MULTIPLIER,
  WEB_SEARCH_USD,
} from "./pricing.js";
import {
  type DB,
  type FileState,
  deleteAgent,
  deleteSession,
  forgetFile,
  getFileStates,
  getMeta,
  insertApiErrors,
  insertRequests,
  recomputeAgent,
  recomputeBoilerplate,
  recomputeSession,
  repriceRequests,
  resetAccumulators,
  restoreTitles,
  setMeta,
} from "./db.js";

export interface IndexResult {
  scanned: number;
  parsed: number;
  removed: number;
  ms: number;
}

export interface Target {
  path: string;
  size: number;
  mtime: number;
  sessionId: string;
  agentId: string | null;
}

interface AgentMeta {
  agentType?: string;
  description?: string;
  toolUseId?: string;
  spawnDepth?: number;
  parentAgentId?: string;
}

/**
 * Enumerate transcripts. Main sessions are `<project>/<sessionId>.jsonl`; subagents live
 * in `<project>/<sessionId>/subagents/agent-<agentId>.jsonl` and carry their own usage,
 * which never appears in the parent file.
 */
export function findTranscripts(root: string): Target[] {
  const out: Target[] = [];
  let entries: { name: string; parentPath: string; isFile(): boolean }[];
  try {
    entries = readdirSync(root, { recursive: true, withFileTypes: true }) as never;
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const dir = entry.parentPath ?? root;
    const target = describe(join(dir, entry.name));
    if (target) out.push(target);
  }
  return out;
}

/** Build a Target from a transcript path, reading its size/mtime. */
function describe(path: string): Target | null {
  let size: number;
  let mtime: number;
  try {
    const st = statSync(path);
    size = st.size;
    mtime = Math.floor(st.mtimeMs);
  } catch {
    return null;
  }
  const parts = dirname(path).split(sep);
  const name = basename(path);
  if (parts[parts.length - 1] === "subagents") {
    const sessionId = parts[parts.length - 2];
    if (!sessionId) return null;
    return { path, size, mtime, sessionId, agentId: name.replace(/^agent-/, "").replace(/\.jsonl$/, "") };
  }
  return { path, size, mtime, sessionId: name.replace(/\.jsonl$/, ""), agentId: null };
}

function readAgentMeta(transcriptPath: string): AgentMeta {
  const metaPath = join(dirname(transcriptPath), `${basename(transcriptPath, ".jsonl")}.meta.json`);
  try {
    return JSON.parse(readFileSync(metaPath, "utf8")) as AgentMeta;
  } catch {
    return {};
  }
}

function upsertAgent(db: DB, agentId: string, sessionId: string, meta: AgentMeta): void {
  db.prepare(`
    INSERT INTO agent (agent_id, session_id, parent_agent_id, spawn_depth, agent_type, description, tool_use_id)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(agent_id) DO UPDATE SET
      session_id = excluded.session_id,
      parent_agent_id = COALESCE(excluded.parent_agent_id, agent.parent_agent_id),
      spawn_depth = excluded.spawn_depth,
      agent_type = COALESCE(excluded.agent_type, agent.agent_type),
      description = COALESCE(excluded.description, agent.description),
      tool_use_id = COALESCE(excluded.tool_use_id, agent.tool_use_id)
  `).run(
    agentId, sessionId, meta.parentAgentId ?? null, meta.spawnDepth ?? 1,
    meta.agentType ?? null, meta.description ?? null, meta.toolUseId ?? null,
  );
}

/**
 * Parse whatever changed in `targets` and fold it into the index. Shared by the full
 * sweep and the targeted live pass, so both stay consistent.
 *
 * `prune` removes rows for transcripts that no longer exist; only the full sweep may do
 * that, since a targeted pass hasn't looked at the whole tree.
 */
function applyTargets(
  db: DB,
  cfg: Config,
  targets: Target[],
  known: Map<string, FileState>,
  prune: boolean,
): { parsed: number; removed: number } {
  const touchedSessions = new Set<string>();
  const touchedAgents = new Set<string>();
  const seen = new Set<string>();
  let parsed = 0;
  let removed = 0;

  // Prepared once: better-sqlite3 recompiles on every prepare(), and this loop runs
  // thousands of times per sweep.
  const insertSession = db.prepare("INSERT OR IGNORE INTO session (session_id, file_path) VALUES (?,?)");
  const updateSession = db.prepare(`
    UPDATE session SET
      file_path = ?,
      cwd = COALESCE(?, cwd),
      git_branch = COALESCE(?, git_branch),
      cc_version = COALESCE(?, cc_version),
      entrypoint = COALESCE(?, entrypoint),
      -- A saved name that only repeated the old generated title goes with it.
      claude_name = CASE WHEN ? IS NOT NULL AND claude_name = ai_title THEN NULL ELSE claude_name END,
      ai_title = COALESCE(?, ai_title),
      custom_title = COALESCE(?, custom_title),
      first_prompt = COALESCE(first_prompt, ?),
      intro_prompt = COALESCE(intro_prompt, ?),
      parent_session_id = COALESCE(parent_session_id, ?),
      coordinator_id = COALESCE(coordinator_id, ?),
      project_id = COALESCE(?, project_id),
      project_name = COALESCE(?, project_name),
      pr_repository = COALESCE(?, pr_repository),
      pr_number = COALESCE(?, pr_number),
      user_turns = user_turns + ?,
      active_seconds = active_seconds + ?,
      started_at = CASE
        WHEN ? IS NULL THEN started_at
        WHEN started_at IS NULL THEN ?
        ELSE MIN(started_at, ?) END,
      last_activity_at = CASE
        WHEN ? IS NULL THEN last_activity_at
        WHEN last_activity_at IS NULL THEN ?
        ELSE MAX(last_activity_at, ?) END
    WHERE session_id = ?
  `);
  const upsertFile = db.prepare(`
    INSERT INTO file (path, size, mtime, bytes_parsed, session_id, agent_id, last_ts)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(path) DO UPDATE SET
      size = excluded.size, mtime = excluded.mtime, bytes_parsed = excluded.bytes_parsed,
      session_id = excluded.session_id, agent_id = excluded.agent_id,
      last_ts = MAX(COALESCE(excluded.last_ts, file.last_ts), COALESCE(file.last_ts, excluded.last_ts))
  `);
  const insertTurn = db.prepare("INSERT OR IGNORE INTO turn (session_id, uuid) VALUES (?,?)");
  const sessionExists = db.prepare("SELECT 1 FROM session WHERE session_id = ?");

  // Nested, so a savepoint: a file that fails leaves nothing half-counted for the retry.
  const indexFile = db.transaction((t: Target): void => {
    const prior = known.get(t.path);
    let fromOffset = 0;
    let priorLastTs: number | null = null;

    if (prior) {
      if (prior.size === t.size && prior.mtime === t.mtime) return; // untouched
      // Growing with a forward mtime is an append. Anything else — smaller, or a clock
      // that moved backwards (restore from backup) — means the old bytes are suspect.
      if (t.size >= prior.size && t.mtime >= prior.mtime) {
        fromOffset = prior.bytes_parsed;
        priorLastTs = prior.last_ts;
      } else {
        forgetFile(db, t.path);
        if (!t.agentId && prior.session_id) resetAccumulators(db, prior.session_id);
      }
    }

    const delta = parseFile(t.path, fromOffset, priorLastTs, cfg.activeGapSeconds);
    parsed++;

    const sessionId = delta.sessionId ?? t.sessionId;
    insertSession.run(sessionId, t.agentId ? "" : t.path);

    if (t.agentId) {
      upsertAgent(db, t.agentId, sessionId, readAgentMeta(t.path));
      touchedAgents.add(t.agentId);
    } else {
      const newTurns = delta.turnIds.filter((id) => id === null || insertTurn.run(sessionId, id).changes > 0).length;
      updateSession.run(
        t.path, delta.cwd, delta.gitBranch, delta.ccVersion, delta.entrypoint,
        delta.aiTitle, delta.aiTitle, delta.customTitle, delta.firstPrompt, delta.introPrompt,
        delta.parentSessionId, delta.coordinatorId, delta.project?.id ?? null, delta.project?.name ?? null,
        delta.prLink?.repository ?? null, delta.prLink?.number ?? null,
        newTurns, delta.activeSecondsDelta,
        // Bounds come from EVERY record, not just the assistant ones: a session whose
        // tail is tool results is still active (design §5).
        delta.firstTs, delta.firstTs, delta.firstTs,
        delta.lastTs, delta.lastTs, delta.lastTs,
        sessionId,
      );
    }

    insertRequests(db, sessionId, t.agentId, t.path, delta.requests, cfg);
    insertApiErrors(db, sessionId, t.agentId, t.path, delta.apiErrors);
    touchedSessions.add(sessionId);
    upsertFile.run(t.path, t.size, t.mtime, delta.bytesParsed, sessionId, t.agentId, delta.lastTs);
  });

  for (const t of targets) {
    seen.add(t.path);
    try {
      indexFile(t);
    } catch (err) {
      // Transcripts are deleted and rewritten under us constantly. One unreadable file
      // must not roll back the whole pass, which is a single transaction.
      console.warn(`index: skipping ${t.path}: ${String(err)}`);
    }
  }

  // The index mirrors the filesystem (design §9.5): transcripts that vanished are dropped.
  if (prune) {
    for (const [path, state] of known) {
      if (seen.has(path)) continue;
      if (state.agent_id) {
        deleteAgent(db, state.agent_id);
        if (state.session_id) touchedSessions.add(state.session_id);
      } else if (state.session_id) {
        // Takes the session's subagent rows and their files with it, so nothing orphans.
        deleteSession(db, state.session_id);
        touchedSessions.delete(state.session_id);
      }
      forgetFile(db, path);
      removed++;
    }
  }

  for (const agentId of touchedAgents) recomputeAgent(db, agentId);
  for (const sessionId of touchedSessions) {
    if (sessionExists.get(sessionId)) recomputeSession(db, sessionId);
  }
  applyGroups(db, cfg, touchedSessions);

  return { parsed, removed };
}

/**
 * A fingerprint of the effective price table. Cost is stored per request (and summed onto
 * the session row so the table can sort on it), which means an edit to `modelPricing` has
 * to invalidate it — otherwise the numbers silently reflect yesterday's prices.
 */
function pricingSignature(cfg: Config): string {
  const table = pricingTable(cfg);
  // Sorted so merely reordering keys in the config file is not a "change".
  const sorted = Object.fromEntries(Object.entries(table).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({
    rev: PRICING_REVISION,
    cacheWrite5m: CACHE_WRITE_5M_MULTIPLIER,
    cacheWrite1h: CACHE_WRITE_1H_MULTIPLIER,
    cacheRead: CACHE_READ_MULTIPLIER,
    usInference: US_INFERENCE_MULTIPLIER,
    webSearch: WEB_SEARCH_USD,
    table: sorted,
  });
}

/** Re-price every request and session, for when the price table changed under us. */
function repriceAll(db: DB, cfg: Config): number {
  const ids = (db.prepare("SELECT session_id FROM session").all() as { session_id: string }[]).map(
    (r) => r.session_id,
  );
  const run = db.transaction(() => {
    repriceRequests(db, cfg);
    for (const id of ids) recomputeSession(db, id);
  });
  run();
  return ids.length;
}

/**
 * Full sweep: stat every transcript, parse what changed, prune what disappeared.
 * Unchanged files cost one stat, so a repeat pass over ~6k files is a few hundred ms.
 */
export function indexOnce(db: DB, cfg: Config = loadConfig()): IndexResult {
  const started = Date.now();
  const targets = findTranscripts(projectsDir());
  const known = getFileStates(db);
  const run = db.transaction(() => applyTargets(db, cfg, targets, known, true));
  const { parsed, removed } = run();
  restoreTitles(db);
  if (parsed > 0 || removed > 0) recomputeBoilerplate(db);

  // A database with no recorded signature was just built with the current prices, so
  // there is nothing to re-price — only a genuine change from a known previous value is.
  const signature = pricingSignature(cfg);
  const previous = getMeta(db, "pricingSignature");
  if (previous !== null && previous !== signature) {
    const n = repriceAll(db, cfg);
    if (n > 0) console.log(`re-priced ${n} sessions after a pricing change`);
  }
  if (previous !== signature) setMeta(db, "pricingSignature", signature);
  setMeta(db, "lastIndexedAt", String(Date.now()));
  const ms = Date.now() - started;
  setMeta(db, "lastPassMs", String(ms));
  return { scanned: targets.length, parsed, removed, ms };
}

/**
 * Index only the transcripts of currently-running sessions.
 *
 * Watching the whole tree is not viable: there are ~1,900 project directories and
 * chokidar v4 has no fsevents backend, so a recursive watch opens a descriptor per
 * directory and dies with EMFILE on macOS. Live sessions are the only ones changing
 * second to second, so poll those directly and leave the rest to the periodic sweep.
 */
export function indexSessions(db: DB, sessionIds: string[], cfg: Config = loadConfig()): IndexResult {
  const started = Date.now();
  if (sessionIds.length === 0) return { scanned: 0, parsed: 0, removed: 0, ms: 0 };

  const targets: Target[] = [];
  for (const sessionId of sessionIds) {
    const row = db.prepare("SELECT file_path FROM session WHERE session_id = ?").get(sessionId) as
      | { file_path: string | null }
      | undefined;
    const main = row?.file_path;
    if (!main) continue;
    for (const path of [main, ...subagentFiles(main)]) {
      const t = describe(path);
      if (t) targets.push(t);
    }
  }

  const known = getFileStates(db);
  const run = db.transaction(() => applyTargets(db, cfg, targets, known, false));
  const { parsed, removed } = run();
  const ms = Date.now() - started;
  if (parsed > 0) setMeta(db, "lastIndexedAt", String(Date.now()));
  return { scanned: targets.length, parsed, removed, ms };
}

function subagentFiles(mainTranscript: string): string[] {
  const dir = join(dirname(mainTranscript), basename(mainTranscript, ".jsonl"), "subagents");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(dir, f));
  } catch {
    return [];
  }
}

/** Group labels are stored so SQL can filter on them; recompute when config changes. */
export function applyGroups(db: DB, cfg: Config, only?: Set<string>): void {
  const stmt = db.prepare("UPDATE session SET project_group = ? WHERE session_id = ?");
  const apply = (rows: { session_id: string; cwd: string | null }[]): void => {
    for (const row of rows) stmt.run(groupFor(row.cwd, cfg), row.session_id);
  };

  if (!only) {
    apply(db.prepare("SELECT session_id, cwd FROM session").all() as { session_id: string; cwd: string | null }[]);
    return;
  }
  if (only.size === 0) return;

  // SQLite caps bound parameters (999 by default), so read the ids in chunks.
  const ids = [...only];
  const CHUNK = 500;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    apply(
      db
        .prepare(`SELECT session_id, cwd FROM session WHERE session_id IN (${slice.map(() => "?").join(",")})`)
        .all(...slice) as { session_id: string; cwd: string | null }[],
    );
  }
}
