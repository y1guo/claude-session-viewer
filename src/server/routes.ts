import { Hono } from "hono";
import type { Config } from "./config.js";
import { contextLimitFor, loadConfig } from "./config.js";
import type { DB } from "./db.js";
import { getBoilerplate, getMeta } from "./db.js";
import { readLiveSessions, statusFor } from "./live.js";
import { sumCost } from "../shared/cost.js";
import { computeStats, type Bucket } from "./stats.js";
import { titleFor, type TitleContext } from "./title.js";
import type {
  AgentRow,
  IndexStatus,
  LineageAgent,
  LineageResponse,
  ModelUsage,
  SessionDetailResponse,
  SessionRow,
  SessionsResponse,
  TimelineAgent,
  TimelineResponse,
  TimelineSession,
  UiConfig,
} from "../shared/types.js";

interface SessionRecord {
  session_id: string;
  file_path: string | null;
  cwd: string | null;
  project_group: string | null;
  git_branch: string | null;
  cc_version: string | null;
  entrypoint: string | null;
  ai_title: string | null;
  custom_title: string | null;
  claude_name: string | null;
  desktop_title: string | null;
  first_prompt: string | null;
  intro_prompt: string | null;
  parent_session_id: string | null;
  coordinator_id: string | null;
  project_id: string | null;
  project_name: string | null;
  pr_repository: string | null;
  pr_number: number | null;
  enriched_title: string | null;
  started_at: number | null;
  last_activity_at: number | null;
  user_turns: number;
  active_seconds: number;
  api_calls: number;
  peak_context: number;
  final_context: number;
  peak_model: string | null;
  output_tokens: number;
  input_tokens: number;
  cache_read: number;
  cache_creation: number;
  models: string;
  rollup_calls: number;
  rollup_peak: number;
  rollup_output: number;
  agent_count: number;
  cost_usd: number | null;
  rollup_cost_usd: number | null;
}

const SORTABLE: Record<string, string> = {
  lastActivity: "last_activity_at",
  started: "started_at",
  turns: "user_turns",
  calls: "api_calls",
  peak: "peak_context",
  output: "output_tokens",
  active: "active_seconds",
  group: "project_group",
  agents: "agent_count",
  cost: "rollup_cost_usd",
};

interface AgentRecord {
  agent_id: string;
  session_id: string;
  parent_agent_id: string | null;
  spawn_depth: number;
  agent_type: string | null;
  description: string | null;
  started_at: number | null;
  last_activity_at: number | null;
  api_calls: number;
  peak_context: number;
  output_tokens: number;
}

/** Take `%`, `_` and the escape character itself literally in a user's search string. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

interface RowContext extends TitleContext {
  cfg: Config;
  live: ReturnType<typeof readLiveSessions>;
  /** How many sessions each session started. */
  started: Map<string, number>;
}

function rowContext(db: DB): RowContext {
  return {
    cfg: loadConfig(),
    live: readLiveSessions(),
    boilerplate: getBoilerplate(db),
    started: new Map(
      (db.prepare("SELECT parent_session_id AS id, COUNT(*) AS n FROM session WHERE parent_session_id IS NOT NULL GROUP BY 1").all() as { id: string; n: number }[]).map((r) => [r.id, r.n]),
    ),
  };
}

/** SQLite caps bound parameters, so read rows by id in chunks. */
function sessionsById(db: DB, ids: string[]): SessionRecord[] {
  const out: SessionRecord[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const slice = ids.slice(i, i + 500);
    out.push(...(db.prepare(`SELECT * FROM session WHERE session_id IN (${slice.map(() => "?").join(",")})`).all(...slice) as SessionRecord[]));
  }
  return out;
}

/** Parents, their parents and so on, of `rows`, leaving out sessions already in `rows`. */
function ancestorsOf(db: DB, rows: SessionRecord[]): SessionRecord[] {
  const seen = new Set(rows.map((r) => r.session_id));
  const out: SessionRecord[] = [];
  for (let level = rows; level.length > 0; ) {
    const missing = [...new Set(level.map((r) => r.parent_session_id))].filter((id): id is string => id !== null && !seen.has(id));
    level = sessionsById(db, missing);
    for (const id of missing) seen.add(id); // including deleted transcripts, or a cycle
    out.push(...level);
  }
  return out;
}

function toRow(r: SessionRecord, ctx: RowContext): SessionRow {
  const { cfg, live } = ctx;
  const liveEntry = live.get(r.session_id);
  const models = JSON.parse(r.models || "[]") as string[];
  return {
    sessionId: r.session_id,
    filePath: r.file_path ?? "",
    cwd: r.cwd,
    projectGroup: r.project_group ?? "unknown",
    gitBranch: r.git_branch,
    ccVersion: r.cc_version,
    entrypoint: r.entrypoint,
    title: titled(r, ctx),
    parentId: r.parent_session_id,
    startedCount: ctx.started.get(r.session_id) ?? 0,
    project: r.project_id ? { id: r.project_id, name: r.project_name ?? "Project" } : null,
    coordinatorId: r.coordinator_id,
    startedAt: r.started_at,
    lastActivityAt: r.last_activity_at,
    userTurns: r.user_turns,
    apiCalls: r.api_calls,
    peakContext: r.peak_context,
    finalContext: r.final_context,
    activeSeconds: Math.round(r.active_seconds),
    models,
    outputTokens: r.output_tokens,
    inputTokens: r.input_tokens,
    cacheRead: r.cache_read,
    cacheCreation: r.cache_creation,
    // Measured against the model that actually produced the peak — see db.peak_model.
    contextLimit: contextLimitFor(r.peak_model, cfg),
    costUsd: r.cost_usd,
    rollup: {
      apiCalls: r.rollup_calls,
      peakContext: r.rollup_peak,
      outputTokens: r.rollup_output,
      agentCount: r.agent_count,
      costUsd: r.rollup_cost_usd,
    },
    live: statusFor(r.session_id, r.last_activity_at, live),
    ...(liveEntry ? { liveName: liveEntry.name ?? undefined, pid: liveEntry.pid } : {}),
  };
}

function titled(r: SessionRecord, ctx: RowContext): string {
  return titleFor(
    {
      customTitle: r.custom_title,
      claudeName: r.claude_name,
      desktopTitle: r.desktop_title,
      aiTitle: r.ai_title,
      enrichedTitle: r.enriched_title,
      firstPrompt: r.first_prompt,
      introPrompt: r.intro_prompt,
      startedByCoordinator: r.coordinator_id !== null,
      prLink: r.pr_repository && r.pr_number !== null ? { repository: r.pr_repository, number: r.pr_number } : null,
      cwd: r.cwd,
      sessionId: r.session_id,
    },
    ctx.cfg,
    ctx,
  );
}

interface UsageRow { agent_id: string | null; model: string; effort: string | null; fast: number; calls: number; cost: number | null }

export function createRoutes(db: DB): Hono {
  const app = new Hono();

  app.get("/api/status", (c) => {
    const counts = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM file) AS indexedFiles,
                (SELECT COUNT(*) FROM session) AS sessions,
                (SELECT COUNT(*) FROM request) AS requests`,
      )
      .get() as { indexedFiles: number; sessions: number; requests: number };
    const lastIndexedAt = getMeta(db, "lastIndexedAt");
    const lastPassMs = getMeta(db, "lastPassMs");
    const body: IndexStatus = {
      ...counts,
      lastIndexedAt: lastIndexedAt ? Number(lastIndexedAt) : null,
      lastPassMs: lastPassMs ? Number(lastPassMs) : null,
    };
    return c.json(body);
  });

  app.get("/api/live", (c) => c.json([...readLiveSessions().values()]));

  app.get("/api/stats", (c) => {
    const p = new URL(c.req.url).searchParams;
    const bucketParam = p.get("bucket");
    const bucket: Bucket =
      bucketParam === "hour" || bucketParam === "week" || bucketParam === "month" ? bucketParam : "day";
    const num = (v: string | null): number | null => (v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
    return c.json(computeStats(db, { from: num(p.get("from")), to: num(p.get("to")), group: p.get("group"), bucket }));
  });

  app.get("/api/timeline", (c) => {
    const p = new URL(c.req.url).searchParams;
    const now = Date.now();
    const from = Number(p.get("from")) || now - 7 * 24 * 3600_000;
    const to = Number(p.get("to")) || now;
    const group = p.get("group");
    // A Gantt with thousands of bars is unreadable and slow; cap it and say how many
    // were left out rather than silently truncating.
    const cap = Math.min(Number(p.get("limit")) || 400, 1500);

    const where = ["COALESCE(last_activity_at,0) >= ?", "COALESCE(started_at, last_activity_at, 0) <= ?"];
    const args: unknown[] = [from, to];
    if (group) {
      where.push("project_group = ?");
      args.push(group);
    }
    const clause = `WHERE ${where.join(" AND ")} AND started_at IS NOT NULL`;

    const total = (db.prepare(`SELECT COUNT(*) AS n FROM session ${clause}`).get(...args) as { n: number }).n;
    const rows = db
      .prepare(`SELECT * FROM session ${clause} ORDER BY started_at DESC LIMIT ?`)
      .all(...args, cap) as SessionRecord[];

    const ctx = rowContext(db);
    const agentStmt = db.prepare(
      `SELECT agent_id, agent_type, description, started_at, last_activity_at, api_calls
       FROM agent WHERE session_id = ? AND started_at IS NOT NULL ORDER BY started_at`,
    );

    const sessions: TimelineSession[] = rows.map((r) => {
      const row = toRow(r, ctx);
      const agents = (
        agentStmt.all(r.session_id) as {
          agent_id: string;
          agent_type: string | null;
          description: string | null;
          started_at: number | null;
          last_activity_at: number | null;
          api_calls: number;
        }[]
      ).map<TimelineAgent>((a) => ({
        agentId: a.agent_id,
        agentType: a.agent_type,
        description: a.description,
        startedAt: a.started_at ?? 0,
        endedAt: a.last_activity_at ?? a.started_at ?? 0,
        apiCalls: a.api_calls,
      }));
      return {
        sessionId: row.sessionId,
        title: row.title,
        projectGroup: row.projectGroup,
        startedAt: r.started_at ?? 0,
        endedAt: r.last_activity_at ?? r.started_at ?? 0,
        apiCalls: row.apiCalls,
        peakContext: row.peakContext,
        costUsd: row.rollup.costUsd,
        live: row.live,
        agents,
      };
    });

    const body: TimelineResponse = { sessions, omitted: Math.max(0, total - sessions.length), from, to };
    return c.json(body);
  });

  app.get("/api/lineage", (c) => {
    const p = new URL(c.req.url).searchParams;
    const where = ["COALESCE(last_activity_at, 0) >= ?"];
    const args: unknown[] = [Number(p.get("from")) || 0];
    const group = p.get("group");
    if (group) {
      where.push("project_group = ?");
      args.push(group);
    }
    const inRange = db.prepare(`SELECT * FROM session WHERE ${where.join(" AND ")}`).all(...args) as SessionRecord[];
    const ctx = rowContext(db);
    const linked = inRange.filter(
      (r) => r.parent_session_id || r.coordinator_id || r.agent_count > 0 || ctx.started.has(r.session_id),
    );

    // Complete each family: ancestors first, then everything any of them started.
    const family = new Map([...linked, ...ancestorsOf(db, linked)].map((r) => [r.session_id, r]));
    const childrenOf = db.prepare("SELECT * FROM session WHERE parent_session_id = ?");
    const queue = [...family.keys()].filter((id) => ctx.started.has(id));
    for (let id; (id = queue.pop()); ) {
      for (const child of childrenOf.all(id) as SessionRecord[]) {
        if (family.has(child.session_id)) continue;
        family.set(child.session_id, child);
        queue.push(child.session_id);
      }
    }

    // One grouped query: a cost lookup per subagent would rescan its whole session each time.
    // The `ts > 0` filter matches db.recomputeSession, so these add up to the session's cost.
    const costs = new Map(
      (
        db
          .prepare("SELECT session_id || '/' || agent_id AS k, SUM(cost_usd) AS cost FROM request WHERE agent_id IS NOT NULL AND ts > 0 GROUP BY session_id, agent_id")
          .all() as { k: string; cost: number | null }[]
      ).map((r) => [r.k, r.cost]),
    );
    const agentStmt = db.prepare(
      `SELECT agent_id AS agentId, parent_agent_id AS parentAgentId, agent_type AS agentType, description,
              started_at AS startedAt, last_activity_at AS lastActivityAt, api_calls AS apiCalls
       FROM agent WHERE session_id = ? ORDER BY started_at`,
    );
    const agentsOf = (id: string): LineageAgent[] =>
      (agentStmt.all(id) as Omit<LineageAgent, "costUsd">[]).map((a) => ({ ...a, costUsd: costs.get(`${id}/${a.agentId}`) ?? null }));
    const body: LineageResponse = {
      sessions: [...family.values()].map((r) => ({
        ...toRow(r, ctx),
        agents: r.agent_count > 0 ? agentsOf(r.session_id) : [],
      })),
      unlinked: inRange.length - linked.length,
    };
    return c.json(body);
  });

  app.get("/api/config", (c) => {
    const cfg = loadConfig();
    // Only what the UI needs to render correctly; never the enricher commands.
    const groupCounts = db
      .prepare(
        `SELECT project_group AS "group", COUNT(*) AS sessions FROM session
         WHERE project_group IS NOT NULL AND project_group <> '' GROUP BY 1 ORDER BY MAX(last_activity_at) DESC`,
      )
      .all() as UiConfig["groupCounts"];
    const body: UiConfig = { showCost: cfg.showCost !== false, groupCounts };
    return c.json(body);
  });

  app.get("/api/sessions", (c) => {
    const ctx = rowContext(db);
    const url = new URL(c.req.url);
    const p = url.searchParams;
    const where: string[] = [];
    const args: unknown[] = [];

    const from = p.get("from");
    const to = p.get("to");
    if (from) {
      where.push("COALESCE(last_activity_at, 0) >= ?");
      args.push(Number(from));
    }
    if (to) {
      where.push("COALESCE(last_activity_at, 0) <= ?");
      args.push(Number(to));
    }
    const group = p.get("group");
    if (group) {
      where.push("project_group = ?");
      args.push(group);
    }
    if (p.get("live")) {
      const ids = [...ctx.live.keys()];
      where.push(`session_id IN (${ids.map(() => "?").join(",")})`);
      args.push(...ids);
    }
    const q = p.get("q");
    if (q) {
      // Every field the title ladder (title.ts) can surface, so what the search matches is
      // what the table shows. enriched_title especially: it outranks the prompt it was
      // derived from, which usually shares none of its words.
      const cols = ["cwd", "project_group", "custom_title", "claude_name", "desktop_title", "enriched_title", "ai_title", "first_prompt", "intro_prompt", "project_name", "pr_repository", "session_id"];
      where.push(`(${cols.map((c) => `COALESCE(${c},'') LIKE ? ESCAPE '\\'`).join(" OR ")})`);
      const like = `%${escapeLike(q)}%`;
      args.push(...cols.map(() => like));
    }

    // Own-property check: a bare `SORTABLE[key]` resolves prototype keys like
    // "constructor", whose stringified function body then lands in the ORDER BY.
    const requestedSort = p.get("sort") ?? "lastActivity";
    const sortKey = Object.hasOwn(SORTABLE, requestedSort) ? SORTABLE[requestedSort]! : "last_activity_at";
    const dir = p.get("dir") === "asc" ? "ASC" : "DESC";
    const limit = Math.min(Number(p.get("limit") ?? 200) || 200, 10_000);
    const offset = Math.max(Number(p.get("offset") ?? 0) || 0, 0);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const total = (db.prepare(`SELECT COUNT(*) AS n FROM session ${clause}`).get(...args) as { n: number }).n;
    const rows = db
      .prepare(`SELECT * FROM session ${clause} ORDER BY ${sortKey} ${dir} NULLS LAST LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as SessionRecord[];

    const body: SessionsResponse = {
      sessions: rows.map((r) => toRow(r, ctx)),
      ancestors: ancestorsOf(db, rows).map((r) => toRow(r, ctx)),
      total,
    };
    return c.json(body);
  });

  app.get("/api/sessions/:id", (c) => {
    const cfg = loadConfig();
    const id = c.req.param("id");
    const rec = db.prepare("SELECT * FROM session WHERE session_id = ?").get(id) as SessionRecord | undefined;
    if (!rec) return c.json({ error: "not found" }, 404);
    const agents = db
      .prepare("SELECT * FROM agent WHERE session_id = ? ORDER BY started_at")
      .all(id) as AgentRecord[];
    const series = (
      db
        .prepare("SELECT ts, context_tokens, output_tokens, model FROM request WHERE session_id = ? AND agent_id IS NULL ORDER BY ts")
        .all(id) as Omit<SessionDetailResponse["series"][number], "context_limit">[]
    ).map((p) => ({ ...p, context_limit: contextLimitFor(p.model, cfg) }));
    // Every agent's errors, not just the main one's: a subagent hitting the session limit
    // stalls the session too. The context plot places them between the requests around them.
    const errors = db
      .prepare("SELECT ts, text, agent_id AS agentId FROM api_error WHERE session_id = ? ORDER BY ts")
      .all(id) as SessionDetailResponse["errors"];
    // What each transcript ran as. Every request row is kept so the calls here add up to
    // api_calls; cost keeps the `ts > 0` filter of db.recomputeSession so the per-agent
    // figures sum to the session's.
    const usageRows = db
      .prepare(
        `SELECT agent_id, COALESCE(model, 'unknown') AS model, effort,
                (speed IS 'fast') AS fast, COUNT(*) AS calls,
                SUM(CASE WHEN ts > 0 THEN cost_usd END) AS cost
         FROM request WHERE session_id = ?
         GROUP BY agent_id, model, effort, fast ORDER BY calls DESC`,
      );
    const usageOf = (session: string): UsageRow[] => usageRows.all(session) as UsageRow[];
    const toUsage = (u: UsageRow): ModelUsage => ({ model: u.model, effort: u.effort, fast: u.fast === 1, apiCalls: u.calls, costUsd: u.cost });
    const usageBy = new Map<string | null, ModelUsage[]>();
    for (const u of usageOf(id)) {
      const list = usageBy.get(u.agent_id) ?? [];
      list.push(toUsage(u));
      usageBy.set(u.agent_id, list);
    }

    const ctx = rowContext(db);
    const session = toRow(rec, ctx);
    const parent = rec.parent_session_id ? sessionsById(db, [rec.parent_session_id])[0] : undefined;
    const children = db
      .prepare("SELECT * FROM session WHERE parent_session_id = ? ORDER BY started_at")
      .all(id) as SessionRecord[];
    const agentRows: AgentRow[] = agents.map((a) => {
      const usage = usageBy.get(a.agent_id) ?? [];
      return {
        agentId: a.agent_id,
        sessionId: a.session_id,
        parentAgentId: a.parent_agent_id,
        spawnDepth: a.spawn_depth,
        agentType: a.agent_type,
        description: a.description,
        startedAt: a.started_at,
        lastActivityAt: a.last_activity_at,
        apiCalls: a.api_calls,
        peakContext: a.peak_context,
        outputTokens: a.output_tokens,
        costUsd: sumCost(usage.map((u) => u.costUsd)),
        usage,
      };
    });
    const body: SessionDetailResponse = {
      session,
      usage: usageBy.get(null) ?? [],
      agents: agentRows,
      series,
      errors,
      contextLimit: session.contextLimit,
      parent: parent ? toRow(parent, ctx) : null,
      children: children.map((r) => ({ ...toRow(r, ctx), usage: usageOf(r.session_id).map(toUsage) })),
    };
    return c.json(body);
  });

  return app;
}
