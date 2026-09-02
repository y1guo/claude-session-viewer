import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IndexStatus, LiveStatus, SessionRow } from "../shared/types.js";
import { fetchSessions, fetchStatus, subscribe, type SessionQuery } from "./api.js";
import { absolute, duration, relative, tokens, usd } from "./format.js";
import Activity from "./Activity.js";
import { Detail } from "./Detail.js";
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
  { key: "cost", label: "Est. cost", sortable: true },
  { key: "agents", label: "Agents", sortable: true },
] as const;

const PAGE = 300;
const NUMERIC = new Set(["turns", "calls", "peak", "output", "active", "agents", "cost"]);

const STATUS_LABEL: Record<LiveStatus, string> = {
  busy: "Busy — working right now",
  idle: "Idle — open, waiting for you",
  running: "Running (SDK session)",
  recent: "Recent — wrote in the last 5 min",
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

function SessionsView({ showCost }: { showCost: boolean }): JSX.Element {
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

  // Only the statuses present in the current result set, so the key stays short.
  const presentStatuses = (["busy", "idle", "running", "recent", "ended"] as const).filter((k) =>
    rows.some((r) => r.live === k),
  );

  // Hiding cost must also drop it as a sort key, or the table sorts by an invisible column.
  const columns = COLUMNS.filter((c) => c.key !== "cost" || showCost);
  useEffect(() => {
    if (!showCost && sort === "cost") setSort("lastActivity");
  }, [showCost, sort]);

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
        {presentStatuses.length > 0 && (
          <p className="muted small caveat">
            <span className="status-key">
              {presentStatuses.map((k) => (
                <span key={k}>
                  <StatusDot status={k} /> {STATUS_LABEL[k]}
                </span>
              ))}
            </span>
          </p>
        )}
        {showCost && (
          <p className="muted small caveat">
            Est. cost includes each session's subagents and is priced at Anthropic API list
            rates — a yardstick for comparing sessions, not a subscription bill.
          </p>
        )}
      </header>

      <div className="table-scroll">
      <table className="sessions">
        <thead>
          <tr>
            <th className="dot-col" />
            {columns.map((c) => (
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
                <span className="title" title={r.title ?? undefined}>
                  {r.title}
                </span>
                {r.liveName && <span className="badge">{r.liveName}</span>}
              </td>
              <td>
                <span className="group" title={r.cwd ?? r.projectGroup}>
                  {r.projectGroup}
                </span>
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
              {showCost && (
                <td
                  className="num"
                  title={
                    r.rollup.agentCount > 0
                      ? `own ${usd(r.costUsd)} · with subagents ${usd(r.rollup.costUsd)}`
                      : undefined
                  }
                >
                  {usd(r.rollup.costUsd)}
                </td>
              )}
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
      {selected && <Detail id={selected} showCost={showCost} onClose={() => setSelected(null)} />}
    </>
  );
}

interface UiConfig {
  showCost: boolean;
  groups: string[];
}

const VIEWS = [
  { key: "sessions", label: "Sessions" },
  { key: "activity", label: "Activity" },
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
      {view === "sessions" && <SessionsView showCost={config.showCost} />}
      {view === "activity" && <Activity groups={config.groups} showCost={config.showCost} />}
      {view === "overview" && <Overview groups={config.groups} showCost={config.showCost} />}
    </div>
  );
}
