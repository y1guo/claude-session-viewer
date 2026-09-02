import type { Config } from "./config.js";
import type { DB } from "./db.js";
import { costOf } from "./pricing.js";
import type { Bucket, StatsQuery, StatsResponse, TokenTotals } from "../shared/stats.js";

export type { Bucket, StatsQuery, StatsResponse, TokenTotals };

/** SQLite strftime pattern per bucket, evaluated in local time. */
const BUCKET_FORMAT: Record<Bucket, string> = {
  hour: "%Y-%m-%dT%H:00",
  day: "%Y-%m-%d",
  week: "%Y-W%W",
  month: "%Y-%m",
};

interface RawRow {
  key: string;
  first_ts: number;
  model: string | null;
  calls: number;
  input_tokens: number;
  cache_read: number;
  cache_creation: number;
  output_tokens: number;
}

const EMPTY = (): TokenTotals => ({
  apiCalls: 0,
  inputTokens: 0,
  cacheRead: 0,
  cacheCreation: 0,
  outputTokens: 0,
  costUsd: null,
});

/**
 * Fold one model's row into a running total, keeping cost null until something prices.
 * Must price identically to the stored per-session cost in db.recomputeSession.
 */
function accumulate(into: TokenTotals, row: RawRow, cfg: Config): void {
  into.apiCalls += row.calls;
  into.inputTokens += row.input_tokens;
  into.cacheRead += row.cache_read;
  into.cacheCreation += row.cache_creation;
  into.outputTokens += row.output_tokens;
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
  if (cost !== null) into.costUsd = (into.costUsd ?? 0) + cost;
}

export function computeStats(db: DB, q: StatsQuery, cfg: Config): StatsResponse {
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.from !== null) {
    where.push("r.ts >= ?");
    args.push(q.from);
  }
  if (q.to !== null) {
    where.push("r.ts <= ?");
    args.push(q.to);
  }
  if (q.group) {
    where.push("s.project_group = ?");
    args.push(q.group);
  }
  // ts = 0 means the record carried no usable timestamp; it would land in 1970.
  where.push("r.ts > 0");
  const clause = `WHERE ${where.join(" AND ")}`;

  const agg = `
    COUNT(*) AS calls,
    COALESCE(SUM(r.input_tokens),0)   AS input_tokens,
    COALESCE(SUM(r.cache_read),0)     AS cache_read,
    COALESCE(SUM(r.cache_creation),0) AS cache_creation,
    COALESCE(SUM(r.output_tokens),0)  AS output_tokens
  `;

  // Every slice is grouped by model as well, because cost is per model.
  const bucketRows = db
    .prepare(
      `SELECT strftime('${BUCKET_FORMAT[q.bucket]}', r.ts/1000, 'unixepoch', 'localtime') AS key,
              MIN(r.ts) AS first_ts, r.model AS model, ${agg}
       FROM request r JOIN session s ON s.session_id = r.session_id
       ${clause}
       GROUP BY key, r.model ORDER BY first_ts`,
    )
    .all(...args) as RawRow[];

  const modelRows = db
    .prepare(
      `SELECT COALESCE(r.model,'unknown') AS key, MIN(r.ts) AS first_ts, r.model AS model, ${agg}
       FROM request r JOIN session s ON s.session_id = r.session_id
       ${clause} GROUP BY r.model`,
    )
    .all(...args) as RawRow[];

  const groupRows = db
    .prepare(
      `SELECT COALESCE(s.project_group,'unknown') AS key, MIN(r.ts) AS first_ts, r.model AS model, ${agg}
       FROM request r JOIN session s ON s.session_id = r.session_id
       ${clause} GROUP BY key, r.model`,
    )
    .all(...args) as RawRow[];

  // --- fold into the shapes the UI wants ---
  const totals = EMPTY();
  const buckets = new Map<string, TokenTotals & { start: number; label: string; sessions: number }>();
  for (const row of bucketRows) {
    accumulate(totals, row, cfg);
    const existing = buckets.get(row.key) ?? { ...EMPTY(), start: row.first_ts, label: row.key, sessions: 0 };
    accumulate(existing, row, cfg);
    existing.start = Math.min(existing.start, row.first_ts);
    buckets.set(row.key, existing);
  }

  const byModel = new Map<string, TokenTotals & { model: string }>();
  for (const row of modelRows) {
    const key = row.model ?? "unknown";
    const existing = byModel.get(key) ?? { ...EMPTY(), model: key };
    accumulate(existing, row, cfg);
    byModel.set(key, existing);
  }

  const byGroup = new Map<string, TokenTotals & { group: string; sessions: number }>();
  for (const row of groupRows) {
    const existing = byGroup.get(row.key) ?? { ...EMPTY(), group: row.key, sessions: 0 };
    accumulate(existing, row, cfg);
    byGroup.set(row.key, existing);
  }

  // Session-scoped counts use the session's own activity window, not per-request rows.
  const sWhere: string[] = [];
  const sArgs: unknown[] = [];
  if (q.from !== null) {
    sWhere.push("COALESCE(last_activity_at,0) >= ?");
    sArgs.push(q.from);
  }
  if (q.to !== null) {
    sWhere.push("COALESCE(last_activity_at,0) <= ?");
    sArgs.push(q.to);
  }
  if (q.group) {
    sWhere.push("project_group = ?");
    sArgs.push(q.group);
  }
  const sClause = sWhere.length ? `WHERE ${sWhere.join(" AND ")}` : "";

  const sessionTotals = db
    .prepare(
      `SELECT COUNT(*) AS sessions, COALESCE(SUM(user_turns),0) AS turns,
              COALESCE(SUM(active_seconds),0) AS active, COALESCE(MAX(peak_context),0) AS peak,
              COALESCE(SUM(agent_count),0) AS subagents
       FROM session ${sClause}`,
    )
    .get(...sArgs) as { sessions: number; turns: number; active: number; peak: number; subagents: number };

  for (const row of db
    .prepare(`SELECT COALESCE(project_group,'unknown') AS g, COUNT(*) AS n FROM session ${sClause} GROUP BY g`)
    .all(...sArgs) as { g: string; n: number }[]) {
    const entry = byGroup.get(row.g);
    if (entry) entry.sessions = row.n;
  }

  for (const row of db
    .prepare(
      `SELECT strftime('${BUCKET_FORMAT[q.bucket]}', last_activity_at/1000, 'unixepoch', 'localtime') AS key,
              COUNT(*) AS n FROM session ${sClause} GROUP BY key`,
    )
    .all(...sArgs) as { key: string; n: number }[]) {
    const entry = buckets.get(row.key);
    if (entry) entry.sessions = row.n;
  }

  const heatmap = (
    db
      .prepare(
        `SELECT CAST(strftime('%w', r.ts/1000, 'unixepoch', 'localtime') AS INTEGER) AS day,
                CAST(strftime('%H', r.ts/1000, 'unixepoch', 'localtime') AS INTEGER) AS hour,
                COUNT(*) AS apiCalls
         FROM request r JOIN session s ON s.session_id = r.session_id
         ${clause} GROUP BY day, hour`,
      )
      .all(...args) as { day: number; hour: number; apiCalls: number }[]
  ).filter((h) => h.day !== null && h.hour !== null);

  // Context distribution, in 25k buckets — enough resolution to see where you actually sit.
  const BUCKET_SIZE = 25_000;
  const peaks = (
    db.prepare(`SELECT peak_context AS p FROM session ${sClause}`).all(...sArgs) as { p: number }[]
  )
    .map((r) => r.p)
    .filter((p) => p > 0)
    .sort((a, b) => a - b);

  const histogram = new Map<number, number>();
  for (const p of peaks) {
    const start = Math.floor(p / BUCKET_SIZE) * BUCKET_SIZE;
    histogram.set(start, (histogram.get(start) ?? 0) + 1);
  }
  const pct = (q2: number): number => (peaks.length === 0 ? 0 : peaks[Math.min(peaks.length - 1, Math.floor(peaks.length * q2))]!);

  return {
    totals: {
      ...totals,
      sessions: sessionTotals.sessions,
      subagents: sessionTotals.subagents,
      userTurns: sessionTotals.turns,
      activeSeconds: sessionTotals.active,
      peakContext: sessionTotals.peak,
    },
    buckets: [...buckets.values()].sort((a, b) => a.start - b.start),
    byModel: [...byModel.values()].sort((a, b) => b.apiCalls - a.apiCalls),
    byGroup: [...byGroup.values()].sort((a, b) => b.apiCalls - a.apiCalls).slice(0, 20),
    heatmap,
    contextHistogram: [...histogram.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([start, sessions]) => ({ start, end: start + BUCKET_SIZE, sessions })),
    contextPercentiles: { p50: pct(0.5), p90: pct(0.9), max: peaks[peaks.length - 1] ?? 0 },
    range: { from: q.from, to: q.to, bucket: q.bucket },
  };
}
