import type { AgentRow, IndexStatus, SessionRow, SessionsResponse } from "../shared/types.js";

export interface SessionQuery {
  from?: number | null;
  to?: number | null;
  group?: string | null;
  q?: string | null;
  sort?: string;
  dir?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

function qs(query: SessionQuery): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  }
  return p.toString();
}

export async function fetchSessions(query: SessionQuery): Promise<SessionsResponse> {
  const res = await fetch(`/api/sessions?${qs(query)}`);
  if (!res.ok) throw new Error(`sessions: ${res.status}`);
  return (await res.json()) as SessionsResponse;
}

export interface SessionDetail {
  session: SessionRow;
  agents: AgentRow[];
  series: { ts: number; context_tokens: number; output_tokens: number; model: string | null }[];
  contextLimit: number;
}

export async function fetchSession(id: string): Promise<SessionDetail> {
  const res = await fetch(`/api/sessions/${id}`);
  if (!res.ok) throw new Error(`session: ${res.status}`);
  return (await res.json()) as SessionDetail;
}

export async function fetchStatus(): Promise<IndexStatus> {
  const res = await fetch("/api/status");
  if (!res.ok) throw new Error(`status: ${res.status}`);
  return (await res.json()) as IndexStatus;
}

/** Server-sent events fire whenever an index pass actually changed something. */
export function subscribe(onChange: () => void): () => void {
  const source = new EventSource("/api/events");
  source.addEventListener("reindexed", onChange);
  return () => source.close();
}
