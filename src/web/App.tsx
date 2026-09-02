import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentRow, IndexStatus, LiveStatus, SessionRow } from "../shared/types.js";
import { fetchSession, fetchSessions, fetchStatus, subscribe, type SessionDetail, type SessionQuery } from "./api.js";
import { absolute, duration, relative, tokens } from "./format.js";
import Overview from "./Overview.js";

const PRESETS = [
  { label: "24h", ms: 24 * 3600_000 },
  { label: "7d", ms: 7 * 24 * 3600_000 },
  { label: "30d", ms: 30 * 24 * 3600_000 },
  { label: "All", ms: null },
] as const;

const COLUMNS = [
  { key: "title", label: "Session", sortable: false },
  { key: "group", label: "Project", sortable: true },
  { key: "started", label: "Started", sortable: true },
  { key: "lastActivity", label: "Last activity", sortable: true },
  { key: "active", label: "Active", sortable: true },
  { key: "turns", label: "Turns", sortable: true },
  { key: "calls", label: "Calls", sortable: true },
  { key: "peak", label: "Peak context", sortable: true },
  { key: "output", label: "Output", sortable: true },
  { key: "agents", label: "Agents", sortable: true },
] as const;

const PAGE = 300;
const NUMERIC = new Set(["turns", "calls", "peak", "output", "active", "agents"]);

const STATUS_LABEL: Record<LiveStatus, string> = {
  busy: "Busy",
  idle: "Idle",
  running: "Running",
  recent: "Recent",
  ended: "Ended",
};

function StatusDot({ status }: { status: LiveStatus }): JSX.Element {
  return <span className={`dot dot-${status}`} title={STATUS_LABEL[status]} aria-label={STATUS_LABEL[status]} />;
}

function ContextBar({ peak, limit }: { peak: number; limit: number }): JSX.Element {
  const pct = Math.min(100, Math.round((peak / limit) * 100));
  return (
    <div className="ctx">
      <div className="ctx-bar" aria-hidden>
        <div className={`ctx-fill ${pct >= 80 ? "hot" : pct >= 50 ? "warm" : ""}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="ctx-label">
        {tokens(peak)} <span className="muted">{pct}%</span>
      </span>
    </div>
  );
}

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

function Detail({ id, onClose }: { id: string; onClose: () => void }): JSX.Element {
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

function SessionsView(): JSX.Element {
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [total, setTotal] = useState(0);
  const [groups, setGroups] = useState<string[]>([]);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [preset, setPreset] = useState<(typeof PRESETS)[number]["label"]>("7d");
  const [group, setGroup] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("lastActivity");
  const [dir, setDir] = useState<"asc" | "desc">("desc");

  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Narrowing the result set should start from the top again.
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [preset, group, debouncedSearch]);

  const query = useMemo<SessionQuery>(() => {
    const ms = PRESETS.find((p) => p.label === preset)?.ms ?? null;
    return {
      from: ms ? Date.now() - ms : null,
      group: group || null,
      q: debouncedSearch || null,
      sort,
      dir,
      limit,
    };
  }, [preset, group, debouncedSearch, sort, dir, limit]);

  // Responses can land out of order (debounced search, SSE-triggered reloads); only the
  // newest request may write to state.
  const latest = useRef(0);
  const load = useCallback(() => {
    const id = ++latest.current;
    fetchSessions(query)
      .then((r) => {
        if (id !== latest.current) return;
        setRows(r.sessions);
        setTotal(r.total);
        setGroups(r.groups);
      })
      .catch((e: unknown) => console.error(e))
      .finally(() => {
        if (id === latest.current) setLoading(false);
      });
    fetchStatus().then(setStatus).catch(() => undefined);
  }, [query]);

  useEffect(load, [load]);

  // One long-lived SSE connection: keying the subscription on `load` would tear down and
  // reopen the stream on every sort click and keystroke.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => subscribe(() => loadRef.current()), []);

  const liveCount = rows.filter((r) => r.live === "busy" || r.live === "idle" || r.live === "running").length;

  const toggleSort = (key: string): void => {
    if (sort === key) setDir(dir === "desc" ? "asc" : "desc");
    else {
      setSort(key);
      setDir("desc");
    }
  };

  return (
    <>
      <header>
        <div className="toolbar">
          <div className="presets" role="group" aria-label="Time range">
            {PRESETS.map((p) => (
              <button key={p.label} className={preset === p.label ? "active" : ""} onClick={() => setPreset(p.label)}>
                {p.label}
              </button>
            ))}
          </div>
          <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Project group">
            <option value="">All projects ({groups.length})</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
          <input
            type="search"
            placeholder="Search cwd, title, prompt…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <p className="muted small">
          {loading ? "Loading…" : `${rows.length} of ${total} sessions`}
          {liveCount > 0 && ` · ${liveCount} live`}
          {status && ` · ${status.requests.toLocaleString()} API calls indexed · last pass ${status.lastPassMs}ms`}
        </p>
      </header>

      <div className="table-scroll">
      <table className="sessions">
        <thead>
          <tr>
            <th className="dot-col" />
            {COLUMNS.map((c) => (
              <th
                key={c.key}
                className={`${c.sortable ? "sortable" : ""} ${NUMERIC.has(c.key) ? "num" : ""}`}
                onClick={c.sortable ? () => toggleSort(c.key) : undefined}
              >
                {c.label}
                {sort === c.key && <span className="caret">{dir === "desc" ? " ▾" : " ▴"}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.sessionId}
              onClick={() => setSelected(r.sessionId)}
              className={selected === r.sessionId ? "selected" : ""}
            >
              <td className="dot-col">
                <StatusDot status={r.live} />
              </td>
              <td className="title-cell">
                <span className="title">{r.title}</span>
                {r.liveName && <span className="badge">{r.liveName}</span>}
              </td>
              <td>
                <span className="group">{r.projectGroup}</span>
              </td>
              <td className="muted">{absolute(r.startedAt)}</td>
              <td>{relative(r.lastActivityAt)}</td>
              <td className="num">{duration(r.activeSeconds)}</td>
              <td className="num">{r.userTurns}</td>
              <td className="num">{r.apiCalls}</td>
              <td>
                <ContextBar peak={r.peakContext} limit={r.contextLimit} />
              </td>
              <td className="num">{tokens(r.outputTokens)}</td>
              <td className="num">{r.rollup.agentCount || ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      {rows.length === 0 && !loading && <p className="pad muted">No sessions match these filters.</p>}
      {rows.length < total && (
        <button className="more" onClick={() => setLimit((n) => n + PAGE)}>
          Load {Math.min(PAGE, total - rows.length)} more ({total - rows.length} remaining)
        </button>
      )}
      {selected && <Detail id={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

interface UiConfig {
  showCost: boolean;
  groups: string[];
}

const VIEWS = [
  { key: "sessions", label: "Sessions" },
  { key: "overview", label: "Overview" },
] as const;

export default function App(): JSX.Element {
  const [view, setView] = useState<(typeof VIEWS)[number]["key"]>("sessions");
  const [config, setConfig] = useState<UiConfig>({ showCost: true, groups: [] });

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json() as Promise<UiConfig>)
      .then(setConfig)
      .catch(() => undefined);
  }, []);

  return (
    <div className="app">
      <h1>Claude sessions</h1>
      <div className="tabs" role="tablist">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            role="tab"
            aria-selected={view === v.key}
            className={view === v.key ? "active" : ""}
            onClick={() => setView(v.key)}
          >
            {v.label}
          </button>
        ))}
      </div>
      {view === "sessions" ? <SessionsView /> : <Overview groups={config.groups} showCost={config.showCost} />}
    </div>
  );
}
