import { useEffect, useState } from "react";
import { sumCost } from "../shared/cost.js";
import type { AgentRow, ModelUsage, SessionDetailResponse } from "../shared/types.js";
import { fetchSession } from "./api.js";
import { absolute, duration, tokens, usd } from "./format.js";

/** `<synthetic>`: a record Claude Code writes itself, counted as a call but never a model. */
const isPlaceholder = (model: string): boolean => model.startsWith("<");

/**
 * Model and effort for one agent, one line per combination it ran as. The two columns list
 * the same combinations in the same order, so a mid-run switch stays paired line by line.
 */
function RunsAs({ usage: all }: { usage: ModelUsage[] }): JSX.Element {
  const usage = all.filter((u) => !isPlaceholder(u.model));
  if (usage.length === 0) return <td colSpan={2} className="muted">—</td>;
  return (
    <>
      <td>
        {usage.map((u, i) => (
          <div key={i} className="mono">
            {u.model}
            {u.fast && <span className="badge">fast</span>}
          </div>
        ))}
      </td>
      <td>
        {usage.map((u, i) =>
          u.effort ? (
            <div key={i}>{u.effort}</div>
          ) : (
            <div key={i} className="muted" title="Not recorded: the model has no effort control, or Claude Code predates recording it">
              —
            </div>
          ),
        )}
      </td>
    </>
  );
}

interface AgentLine {
  key: string;
  depth: number;
  label: JSX.Element;
  usage: ModelUsage[];
  apiCalls: number;
  peakContext: number;
  outputTokens: number;
  costUsd: number | null;
  startedAt: number | null;
}

function AgentTable({ data, showCost }: { data: SessionDetailResponse; showCost: boolean }): JSX.Element {
  const s = data.session;
  const byParent = new Map<string | null, AgentRow[]>();
  for (const a of data.agents) {
    const key = a.parentAgentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(a);
    byParent.set(key, list);
  }
  const subagents = (parent: string | null, depth: number): AgentLine[] =>
    (byParent.get(parent) ?? []).flatMap((a) => [
      {
        key: a.agentId,
        depth,
        label: (
          <>
            <span className="agent-type">{a.agentType ?? "agent"}</span> <span className="muted">{a.description ?? ""}</span>
          </>
        ),
        usage: a.usage,
        apiCalls: a.apiCalls,
        peakContext: a.peakContext,
        outputTokens: a.outputTokens,
        costUsd: a.costUsd,
        startedAt: a.startedAt,
      },
      ...subagents(a.agentId, depth + 1),
    ]);

  const lines: AgentLine[] = [
    {
      key: "main",
      depth: 0,
      label: <strong>Main agent</strong>,
      usage: data.usage,
      apiCalls: s.apiCalls,
      peakContext: s.peakContext,
      outputTokens: s.outputTokens,
      costUsd: s.costUsd,
      startedAt: s.startedAt,
    },
    ...subagents(null, 1),
  ];

  return (
    <div className="table-scroll">
      <table className="subtable">
        <thead>
          <tr>
            <th>Agent</th>
            <th>Model</th>
            <th>Effort</th>
            <th className="num">Calls</th>
            <th className="num">Peak ctx</th>
            <th className="num">Output</th>
            {showCost && <th className="num">Est. cost</th>}
            <th className="num">Started</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} className={l.depth === 0 ? "main-agent" : undefined}>
              <td style={{ paddingLeft: 8 + (l.depth > 0 ? (l.depth - 1) * 16 + 12 : 0) }}>{l.label}</td>
              <RunsAs usage={l.usage} />
              <td className="num">{l.apiCalls}</td>
              <td className="num">{tokens(l.peakContext)}</td>
              <td className="num">{tokens(l.outputTokens)}</td>
              {showCost && <td className="num">{usd(l.costUsd)}</td>}
              <td className="num muted">{absolute(l.startedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Calls and cost per model, split main vs subagents — how a mixed-model session adds up. */
function SpendByModel({ data, showCost }: { data: SessionDetailResponse; showCost: boolean }): JSX.Element {
  interface Row {
    model: string;
    mainCalls: number;
    mainCost: number | null;
    subCalls: number;
    subCost: number | null;
  }
  const totalCost = (r: Row): number | null => sumCost([r.mainCost, r.subCost]);
  const rows = new Map<string, Row>();
  const add = (usage: ModelUsage[], main: boolean): void => {
    for (const u of usage) {
      const r = rows.get(u.model) ?? { model: u.model, mainCalls: 0, mainCost: null, subCalls: 0, subCost: null };
      if (main) {
        r.mainCalls += u.apiCalls;
        r.mainCost = sumCost([r.mainCost, u.costUsd]);
      } else {
        r.subCalls += u.apiCalls;
        r.subCost = sumCost([r.subCost, u.costUsd]);
      }
      rows.set(u.model, r);
    }
  };
  add(data.usage, true);
  for (const a of data.agents) add(a.usage, false);
  // Costliest first; unpriced models (null cost) after every priced one, then by calls.
  const rank = (r: Row): [number, number] => [totalCost(r) ?? -1, r.mainCalls + r.subCalls];
  const list = [...rows.values()].sort((a, b) => {
    const [aCost, aCalls] = rank(a);
    const [bCost, bCalls] = rank(b);
    return bCost - aCost || bCalls - aCalls;
  });
  if (list.length === 0) return <p className="muted pad">No requests.</p>;

  const total: Row = {
    model: "Total",
    mainCalls: list.reduce((n, r) => n + r.mainCalls, 0),
    mainCost: sumCost(list.map((r) => r.mainCost)),
    subCalls: list.reduce((n, r) => n + r.subCalls, 0),
    subCost: sumCost(list.map((r) => r.subCost)),
  };
  const cells = (r: Row): JSX.Element => (
    <>
      <td className="num">{r.mainCalls || "—"}</td>
      {showCost && <td className="num">{r.mainCalls ? usd(r.mainCost) : "—"}</td>}
      <td className="num">{r.subCalls || "—"}</td>
      {showCost && <td className="num">{r.subCalls ? usd(r.subCost) : "—"}</td>}
      {showCost && <td className="num">{usd(totalCost(r))}</td>}
    </>
  );

  return (
    <div className="table-scroll">
      <table className="subtable">
        <thead>
          <tr>
            <th>Model</th>
            <th className="num">Main calls</th>
            {showCost && <th className="num">Main cost</th>}
            <th className="num">Subagent calls</th>
            {showCost && <th className="num">Subagent cost</th>}
            {showCost && <th className="num">Total cost</th>}
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.model}>
              <td className="mono">
                {r.model}
                {isPlaceholder(r.model) ? (
                  <span className="badge" title="Written by Claude Code itself: counted in calls, but no API request and no cost">
                    not a model
                  </span>
                ) : (
                  showCost &&
                  totalCost(r) === null && (
                    <span className="badge" title="No known price for this model; it contributes nothing to the totals">
                      unpriced
                    </span>
                  )
                )}
              </td>
              {cells(r)}
            </tr>
          ))}
          {list.length > 1 && (
            <tr className="total-row">
              <td>Total</td>
              {cells(total)}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function Detail({ id, showCost, onClose }: { id: string; showCost: boolean; onClose: () => void }): JSX.Element {
  const [data, setData] = useState<SessionDetailResponse | null>(null);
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
        {s.entrypoint ?? "?"} · CC {s.ccVersion ?? "?"} · {absolute(s.startedAt)} → {absolute(s.lastActivityAt)}
      </p>

      <h3>Agents (main + {data.agents.length} subagents)</h3>
      <AgentTable data={data} showCost={showCost} />

      <h3>Spend by model</h3>
      <SpendByModel data={data} showCost={showCost} />

      <h3>Context growth</h3>
      <ContextSpark series={data.series} limit={data.contextLimit} />
    </div>
  );
}

/** Per-call context occupancy — makes compaction points and context bloat visible. */
function ContextSpark({ series, limit }: { series: SessionDetailResponse["series"]; limit: number }): JSX.Element {
  if (series.length < 2) return <p className="muted pad">Not enough requests to plot.</p>;
  const w = 640;
  const h = 120;
  const max = Math.max(limit * 0.25, ...series.map((p) => p.context_tokens));
  const points = series
    .map((p, i) => `${(i / (series.length - 1)) * w},${h - (p.context_tokens / max) * h}`)
    .join(" ");
  // The label lives outside the SVG: preserveAspectRatio="none" would stretch its text.
  return (
    <>
      <p className="muted small">
        {tokens(max)} peak · limit {tokens(limit)}
      </p>
      <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Context tokens per request">
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
    </>
  );
}
