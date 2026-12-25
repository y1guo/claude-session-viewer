import { sumCost } from "../shared/cost.js";
import type { DB } from "./db.js";
import type { Bucket, StatsResponse, TokenTotals } from "../shared/stats.js";

interface StatsQuery {
  from: number | null;
  to: number | null;
  group: string | null;
  bucket: Bucket;
}

/** SQLite strftime pattern per bucket, evaluated in local time. */
const BUCKET_FORMAT: Record<Bucket, string> = {
  hour: "%Y-%m-%dT%H:00",
  day: "%Y-%m-%d",
  week: "%Y-W%W",
  month: "%Y-%m",
};

interface RawRow {
  key: string;
  calls: number;
  input_tokens: number;
  cache_read: number;
  cache_creation: number;
  output_tokens: number;
  cost_usd: number | null;
}

const totalsOf = (row: RawRow): TokenTotals => ({
  apiCalls: row.calls,
  inputTokens: row.input_tokens,
  cacheRead: row.cache_read,
  cacheCreation: row.cache_creation,
  outputTokens: row.output_tokens,
  costUsd: row.cost_usd,
});

export function computeStats(db: DB, q: StatsQuery): StatsResponse {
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
    COALESCE(SUM(r.output_tokens),0)  AS output_tokens,
    SUM(r.cost_usd)                   AS cost_usd
  `;

  // Cost is already priced per request (db.request.cost_usd), so slices just sum it.
  const bucketRows = db
    .prepare(
      `SELECT strftime('${BUCKET_FORMAT[q.bucket]}', r.ts/1000, 'unixepoch', 'localtime') AS key,
              MIN(r.ts) AS first_ts, ${agg}
       FROM request r JOIN session s ON s.session_id = r.session_id
       ${clause}
       GROUP BY key ORDER BY first_ts`,
    )
    .all(...args) as (RawRow & { first_ts: number })[];

  const modelRows = db
    .prepare(
      `SELECT COALESCE(r.model,'unknown') AS key, ${agg}
       FROM request r JOIN session s ON s.session_id = r.session_id
       ${clause} GROUP BY key`,
    )
    .all(...args) as RawRow[];

  const groupRows = db
    .prepare(
      `SELECT COALESCE(s.project_group,'unknown') AS key, ${agg}
       FROM request r JOIN session s ON s.session_id = r.session_id
       ${clause} GROUP BY key`,
    )
    .all(...args) as RawRow[];

  // --- the shapes the UI wants ---
  const total = (of: (row: RawRow) => number): number => bucketRows.reduce((n, row) => n + of(row), 0);
  const totals: TokenTotals = {
    apiCalls: total((r) => r.calls),
    inputTokens: total((r) => r.input_tokens),
    cacheRead: total((r) => r.cache_read),
    cacheCreation: total((r) => r.cache_creation),
    outputTokens: total((r) => r.output_tokens),
    // Null until something has a price.
    costUsd: sumCost(bucketRows.map((r) => r.cost_usd)),
  };
  const buckets = new Map(bucketRows.map((row) => [row.key, { ...totalsOf(row), start: row.first_ts, label: row.key, sessions: 0 }]));
  const byModel = modelRows.map((row) => ({ ...totalsOf(row), model: row.key }));
  const byGroup = new Map(groupRows.map((row) => [row.key, { ...totalsOf(row), group: row.key, sessions: 0 }]));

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

  const heatmap = db
    .prepare(
      `SELECT CAST(strftime('%w', r.ts/1000, 'unixepoch', 'localtime') AS INTEGER) AS day,
              CAST(strftime('%H', r.ts/1000, 'unixepoch', 'localtime') AS INTEGER) AS hour,
              COUNT(*) AS apiCalls
       FROM request r JOIN session s ON s.session_id = r.session_id
       ${clause} GROUP BY day, hour`,
    )
    .all(...args) as StatsResponse["heatmap"];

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
      activeSeconds: Math.round(sessionTotals.active),
      peakContext: sessionTotals.peak,
    },
    buckets: [...buckets.values()],
    byModel: byModel.sort((a, b) => b.apiCalls - a.apiCalls),
    byGroup: [...byGroup.values()].sort((a, b) => b.apiCalls - a.apiCalls).slice(0, 20),
    heatmap,
    contextHistogram: [...histogram.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([start, sessions]) => ({ start, end: start + BUCKET_SIZE, sessions })),
    contextPercentiles: { p50: pct(0.5), p90: pct(0.9), max: peaks[peaks.length - 1] ?? 0 },
    range: { from: q.from, to: q.to, bucket: q.bucket },
  };
}
