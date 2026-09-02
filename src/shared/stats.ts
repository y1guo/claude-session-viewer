/** Shapes returned by GET /api/stats, shared by the server and the UI. */

export type Bucket = "hour" | "day" | "week" | "month";

export interface StatsQuery {
  from: number | null;
  to: number | null;
  group: string | null;
  bucket: Bucket;
}

export interface TokenTotals {
  apiCalls: number;
  inputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  outputTokens: number;
  /** null when no request in the slice had a priced model. */
  costUsd: number | null;
}

export interface StatsResponse {
  totals: TokenTotals & {
    sessions: number;
    subagents: number;
    userTurns: number;
    activeSeconds: number;
    peakContext: number;
  };
  buckets: (TokenTotals & { start: number; label: string; sessions: number })[];
  byModel: (TokenTotals & { model: string })[];
  byGroup: (TokenTotals & { group: string; sessions: number })[];
  /** Local-time day-of-week (0=Sun) x hour activity, from request timestamps. */
  heatmap: { day: number; hour: number; apiCalls: number }[];
  /** Distribution of per-session peak context, plus the markers worth drawing. */
  contextHistogram: { start: number; end: number; sessions: number }[];
  contextPercentiles: { p50: number; p90: number; max: number };
  /** Echoed back so the UI can label the range it actually got. */
  range: { from: number | null; to: number | null; bucket: Bucket };
}
