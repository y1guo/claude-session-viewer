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
  title: string;
  /** The session whose command started this one. Null means none was recorded, not "none". */
  parentId: string | null;
  /** How many sessions this one started, whatever the current filters show. */
  startedCount: number;
  /** The claude.ai project this session is a thread of. */
  project: { id: string; name: string } | null;
  /** The project coordinator that started it: a cloud session with no transcript here. */
  coordinatorId: string | null;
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
  /** Errors Claude Code showed in place of a response; not API calls. `agentId` is null for the main agent. */
  errors: { ts: number; text: string; agentId: string | null }[];
  contextLimit: number;
  /** The session that started this one, and the ones it started (design §12). */
  parent: SessionRow | null;
  children: (SessionRow & { /** With its agents. */ usage: ModelUsage[] })[];
}

export interface SessionsResponse {
  sessions: SessionRow[];
  /** Parents that are not among the rows above, so every child has a place. */
  ancestors: SessionRow[];
  total: number;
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

export interface LineageAgent {
  agentId: string;
  parentAgentId: string | null;
  agentType: string | null;
  description: string | null;
  startedAt: number | null;
  lastActivityAt: number | null;
  apiCalls: number;
  costUsd: number | null;
}

export interface LineageSession extends SessionRow {
  agents: LineageAgent[];
}

/** Every session with at least one recorded link, with its parents and descendants. */
export interface LineageResponse {
  sessions: LineageSession[];
  /** Sessions in range that recorded no link of any kind. */
  unlinked: number;
}

export interface UiConfig {
  showCost: boolean;
  groupCounts: { group: string; sessions: number }[];
}

export interface TimelineResponse {
  sessions: TimelineSession[];
  /** Sessions dropped by the render cap, so the UI can say so instead of lying. */
  omitted: number;
  from: number;
  to: number;
}
