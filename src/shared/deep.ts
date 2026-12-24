/** Types of /api/next, shared by the server and the interface at /next. */

export type LayerKey = "sys" | "tools" | "rules" | "you" | "claude" | "res";

export const CAUSES = ["carry", "fresh", "out", "redo"] as const;
/** What a call's money went to: re-reading, taking in new text, writing, and paying again after the cache was lost. */
export type CauseKey = (typeof CAUSES)[number];
export type CauseSplit = [carry: number, fresh: number, out: number, redo: number];

export type RebuildCause = "compact" | "model" | "setup" | "hour" | "pause" | "other";

export interface DeepCall {
  seq: number;
  line: number;
  lastLine: number;
  /** When the request was sent; null where Claude Code did not record it. */
  start: number | null;
  ts: number;
  end: number;
  model: string | null;
  effort: string | null;
  fast: boolean;
  input: number;
  read: number;
  write: number;
  output: number;
  thinking: number;
  /** Exact: input + cache read + cache write. */
  context: number;
  /** What the model can hold, from the configuration. */
  limit: number;
  /** `context` divided between the layers in proportion to their text. Estimated. */
  layers: number[];
  /** Whether the request itself was recorded, so the layers come from what was really sent. */
  recorded: boolean;
  cause: RebuildCause | null;
  /** Tokens sent again because of `cause`; 0 otherwise. */
  redo: number;
  gap: number;
  say: string | null;
  cost: CauseSplit | null;
}

export interface DeepTool {
  id: string;
  name: string;
  label: string;
  seq: number;
  line: number;
  resultLine: number | null;
  start: number;
  end: number | null;
  error: boolean;
  tokens: number | null;
}

export interface DeepEvent {
  line: number;
  kind: "prompt" | "auto" | "compact" | "error" | "retry" | "pr";
  ts: number;
  seq: number;
  label: string;
}

export interface FileInfo {
  id: number;
  path: string;
  sessionId: string;
  agentId: string | null;
  size: number;
  lines: number;
}

export interface ReplayResponse {
  file: FileInfo;
  /** Every transcript of the session: its own first, then its agents'. */
  files: FileInfo[];
  scale: Scale;
  calls: DeepCall[];
  tools: DeepTool[];
  events: DeepEvent[];
}

export interface ContextPart {
  layer: number;
  type: string;
  name?: string;
  /** Estimated tokens. */
  tokens: number;
  preview: string;
  /** The transcript line it was read from. */
  line: number;
}
export interface ContextResponse {
  recorded: boolean;
  /** Messages the transcript does not hold; 0 when the context is complete. */
  missing: number;
  messages: number;
  total: number;
  parts: ContextPart[];
}

export interface LinesResponse {
  file: FileInfo;
  kinds: string[];
  /** One entry per line, in file order. */
  n: number[];
  kind: number[];
  ts: (number | null)[];
}

export interface SearchHit {
  file: number;
  sessionId: string;
  agentId: string | null;
  n: number;
  kind: string;
  ts: number | null;
  before: string;
  match: string;
  after: string;
}

export interface Lane {
  sessionId: string;
  /** [time, exact context, tool results' part, the conversation's part] */
  points: [ts: number, context: number, results: number, own: number][];
  /** What it was doing at its last recorded moment. */
  doing: { kind: "tool" | "say"; name: string; label: string } | null;
}
/** The context that fills a drawing of normal height, and what says so. A larger one gets a taller row. */
export interface Scale { full: number; from: "compactions" | "setting" | "largest" }
export interface LanesResponse { from: number; to: number; scale: Scale; lanes: Lane[] }

export interface SpendSession { sessionId: string; cost: CauseSplit }
export interface SpendRebuild { sessionId: string; agentId: string | null; seq: number; ts: number; cause: RebuildCause; gap: number; tokens: number; cost: number }
export interface SpendResult { sessionId: string; agentId: string | null; seq: number; ts: number; name: string; label: string; tokens: number; carried: number; cost: number }
export interface SpendResponse {
  total: CauseSplit;
  calls: number;
  /** Calls whose model has no known price; they are in no amount here. */
  unpriced: number;
  days: { day: number; cost: CauseSplit; calls: number }[];
  sessions: SpendSession[];
  models: { model: string; cost: CauseSplit; calls: number }[];
  rebuilds: SpendRebuild[];
  results: SpendResult[];
  tools: { name: string; calls: number; errors: number; ms: number; tokens: number; carry: number }[];
  /** Amount paid to carry the system prompt, tools and rules through every call. */
  setup: number;
}

export interface SetupItem {
  id: string;
  layer: LayerKey;
  name: string;
  detail: string;
  /** Estimated tokens in one call. */
  tokens: number;
  /** Calls that carried it. */
  calls: number;
  /** Transcripts that loaded it, and those that used it (null when use cannot be seen). */
  loaded: number;
  used: number | null;
  /** Estimated amount it cost in the period. */
  cost: number;
  children?: { name: string; tokens: number; uses: number }[];
}
export interface SetupResponse { calls: number; items: SetupItem[] }

export interface DeepStatus {
  /** The whole history has been read once. */
  ready: boolean;
  done: number;
  total: number;
  files: number;
  /** The process that reads the transcripts ended and is being started again. */
  stopped: boolean;
}

/** By session: [exact context, tool results' part, the conversation's part] */
export interface ShapesResponse { scale: Scale; shapes: Record<string, [context: number, results: number, own: number][]> }

/** What the list says about a session, apart from what the first index knows. Agents are included, except in `compactions`. */
export interface SessionMetrics {
  /** Calls of the session itself that came right after a compaction. */
  compactions: number;
  /** Tokens sent, and how many of them came from the cache. */
  sent: number;
  read: number;
  /** Tokens sent again because the cache had lost them, and their price: null if costs are off or a price is unknown. */
  again: number;
  lost: number | null;
}
export type MetricsResponse = Record<string, SessionMetrics>;

/** Calls, and their price, per quarter of an hour of each local day. */
export interface DaysResponse { days: { day: number; calls: number[]; cost: number[] }[] }
