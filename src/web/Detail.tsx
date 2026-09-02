import { useEffect, useState } from "react";
import type { AgentRow } from "../shared/types.js";
import { fetchSession, type SessionDetail } from "./api.js";
import { absolute, duration, tokens, usd } from "./format.js";

function AgentTree({ agents }: { agents: AgentRow[] }): JSX.Element {
  if (agents.length === 0) return <p className="muted pad">No subagents.</p>;
  const byParent = new Map<string | null, AgentRow[]>();
  for (const a of agents) {
    const key = a.parentAgentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(a);
    byParent.set(key, list);
  }
  const render = (parent: string | null, depth: number): JSX.Element[] =>
    (byParent.get(parent) ?? []).flatMap((a) => [
      <tr key={a.agentId}>
        <td style={{ paddingLeft: 12 + depth * 16 }}>
          <span className="agent-type">{a.agentType ?? "agent"}</span>{" "}
          <span className="muted">{a.description ?? ""}</span>
        </td>
        <td className="num">{a.apiCalls}</td>
        <td className="num">{tokens(a.peakContext)}</td>
        <td className="num">{tokens(a.outputTokens)}</td>
        <td className="num muted">{absolute(a.startedAt)}</td>
      </tr>,
      ...render(a.agentId, depth + 1),
    ]);
  return (
    <table className="subtable">
      <thead>
        <tr>
          <th>Subagent</th>
          <th className="num">Calls</th>
          <th className="num">Peak ctx</th>
          <th className="num">Output</th>
          <th className="num">Started</th>
        </tr>
      </thead>
      <tbody>{render(null, 0)}</tbody>
    </table>
  );
}

export function Detail({ id, showCost, onClose }: { id: string; showCost: boolean; onClose: () => void }): JSX.Element {
  const [data, setData] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSession(id)
      .then((d) => !cancelled && setData(d))
      .catch((e: unknown) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (error) return <div className="detail pad">{error}</div>;
  if (!data) return <div className="detail pad muted">Loading…</div>;
  const s = data.session;

  return (
    <div className="detail">
      <div className="detail-head">
        <div>
          <h2>{s.title}</h2>
          <p className="muted mono small">{s.cwd}</p>
        </div>
        <button onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>

      <div className="stat-grid">
        <div>
          <span className="stat-label">Own calls</span>
          <span className="stat-value">{s.apiCalls}</span>
        </div>
        <div>
          <span className="stat-label">With subagents</span>
          <span className="stat-value">{s.rollup.apiCalls}</span>
        </div>
        <div>
          <span className="stat-label">Peak context</span>
          <span className="stat-value">{tokens(s.peakContext)}</span>
        </div>
        <div>
          <span className="stat-label">Output</span>
          <span className="stat-value">{tokens(s.outputTokens)}</span>
        </div>
        <div>
          <span className="stat-label">Active</span>
          <span className="stat-value">{duration(s.activeSeconds)}</span>
        </div>
        <div>
          <span className="stat-label">Turns</span>
          <span className="stat-value">{s.userTurns}</span>
        </div>
        {showCost && s.rollup.costUsd !== null && (
          <>
            <div>
              <span className="stat-label">Own cost</span>
              <span className="stat-value">{usd(s.costUsd)}</span>
            </div>
            <div>
              <span className="stat-label">With subagents</span>
              <span className="stat-value">{usd(s.rollup.costUsd)}</span>
            </div>
          </>
        )}
      </div>

      <p className="muted small">
        {s.models.join(", ") || "unknown model"} · {s.entrypoint ?? "?"} · CC {s.ccVersion ?? "?"} ·{" "}
        {absolute(s.startedAt)} → {absolute(s.lastActivityAt)}
      </p>

      <h3>Context growth</h3>
      <ContextSpark series={data.series} limit={data.contextLimit} />

      <h3>Subagents ({data.agents.length})</h3>
      <AgentTree agents={data.agents} />
    </div>
  );
}

/** Per-call context occupancy — makes compaction points and context bloat visible. */
function ContextSpark({ series, limit }: { series: SessionDetail["series"]; limit: number }): JSX.Element {
  if (series.length < 2) return <p className="muted pad">Not enough requests to plot.</p>;
  const w = 640;
  const h = 120;
  const max = Math.max(limit * 0.25, ...series.map((p) => p.context_tokens));
  const points = series
    .map((p, i) => `${(i / (series.length - 1)) * w},${h - (p.context_tokens / max) * h}`)
    .join(" ");
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Context tokens per request">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} />
      <text x={4} y={12} className="spark-label">
        {tokens(max)} peak · limit {tokens(limit)}
      </text>
    </svg>
  );
}

