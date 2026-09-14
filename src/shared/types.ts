/** Types shared by the indexer, the HTTP API, and the web UI. */

export type LiveStatus = "busy" | "idle" | "running" | "recent" | "ended";

export interface SessionRow {
  sessionId: string;
  filePath: string;
  cwd: string | null;
  projectGroup: string;
  gitBranch: string | null;
  ccVersion: string | null;
  entrypoint: string | null;
  title: string | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  userTurns: number;
  apiCalls: number;
  peakContext: number;
  finalContext: number;
  activeSeconds: number;
  models: string[];
  /** Kept as four separate series: they differ ~10x in cost and must never be summed. */
  outputTokens: number;
  inputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  /** Resolved from config for this session's model; the denominator of the context %. */
  contextLimit: number;
  /** Estimated USD at API list prices; null when the model has no known price. */
  costUsd: number | null;
  /** Totals including every descendant subagent. */
  rollup: {
    apiCalls: number;
    peakContext: number;
    outputTokens: number;
    agentCount: number;
    /** Estimated USD including every descendant subagent. */
    costUsd: number | null;
  };
  live: LiveStatus;
  /** Present only while the session is live. */
  liveName?: string;
  pid?: number;
}

/**
 * One transcript's requests grouped by what they ran as. A main agent or subagent can
 * switch model or effort mid-run, so each is described by a list of these, not one value.
 */
export interface ModelUsage {
  model: string;
  /** null when the model has no effort control or the transcript predates recording it. */
  effort: string | null;
  /** Ran in fast mode. Older transcripts record no speed at all, which is standard. */
  fast: boolean;
  apiCalls: number;
  /** Estimated USD; null when the model has no known price. */
  costUsd: number | null;
}

export interface AgentRow {
  agentId: string;
  sessionId: string;
  parentAgentId: string | null;
  spawnDepth: number;
  agentType: string | null;
  description: string | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  apiCalls: number;
  peakContext: number;
  outputTokens: number;
  /** Estimated USD for this subagent's own requests, excluding its descendants. */
  costUsd: number | null;
  usage: ModelUsage[];
}

export interface SessionDetailResponse {
  session: SessionRow;
  /** The main agent's own requests; each subagent carries its own `usage`. */
  usage: ModelUsage[];
  agents: AgentRow[];
  /** `context_limit` is the window of the model that made that request (design §5). */
  series: { ts: number; context_tokens: number; output_tokens: number; model: string | null; context_limit: number }[];
  /** Errors Claude Code showed in place of a response; not API calls. `agent` is null for the main agent. */
  /** `agentId` is null for the main agent. */
  errors: { ts: number; text: string; agentId: string | null }[];
  contextLimit: number;
}

export interface SessionsResponse {
  sessions: SessionRow[];
  total: number;
  groups: string[];
}

export interface IndexStatus {
  indexedFiles: number;
  sessions: number;
  requests: number;
  lastIndexedAt: number | null;
  /** Wall-clock ms of the last completed index pass. */
  lastPassMs: number | null;
}

export interface TimelineAgent {
  agentId: string;
  agentType: string | null;
  description: string | null;
  startedAt: number;
  endedAt: number;
  apiCalls: number;
}

export interface TimelineSession {
  sessionId: string;
  title: string;
  projectGroup: string;
  startedAt: number;
  endedAt: number;
  apiCalls: number;
  peakContext: number;
  costUsd: number | null;
  live: LiveStatus;
  agents: TimelineAgent[];
}

export interface TimelineResponse {
  sessions: TimelineSession[];
  /** Sessions dropped by the render cap, so the UI can say so instead of lying. */
  omitted: number;
  from: number;
  to: number;
}
