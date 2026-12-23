import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { sumCost } from "../shared/cost.js";
import type { AgentRow, ModelUsage, SessionDetailResponse, SessionRow } from "../shared/types.js";
import { fetchSession, useLoad } from "./api.js";
import { useTooltip } from "./charts.js";
import { absolute, duration, plural, tokens, usd } from "./format.js";
import { buildForest, foldRepeats } from "./tree.js";
import { Context, Failed, Icon, isTyping, originOf, SHOW_IN_MAP, Skeleton, Status } from "./ui.js";
import { follow, navigate, toUrl, type UrlState } from "./url.js";

/**
 * Model and effort for one agent, one line per combination it ran as. The two columns list
 * the same combinations in the same order, so a mid-run switch stays paired line by line.
 */
function RunsAs({ usage }: { usage: ModelUsage[] }): JSX.Element {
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
  type: string;
  usage: ModelUsage[];
  apiCalls: number;
  peakContext: number;
  outputTokens: number;
  costUsd: number | null;
  startedAt: number | null;
}

type AgentSort = "agent" | "calls" | "peak" | "output" | "cost" | "started";

const AGENT_SORT_VALUE: Record<AgentSort, (l: AgentLine) => number | string | null> = {
  agent: (l) => l.type,
  calls: (l) => l.apiCalls,
  peak: (l) => l.peakContext,
  output: (l) => l.outputTokens,
  cost: (l) => l.costUsd,
  started: (l) => l.startedAt,
};

/** Compare two lines on `key`; missing values sort last in either direction. */
function compareLines(a: AgentLine, b: AgentLine, key: AgentSort, dir: "asc" | "desc"): number {
  const va = AGENT_SORT_VALUE[key](a);
  const vb = AGENT_SORT_VALUE[key](b);
  if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
  const order = typeof va === "string" || typeof vb === "string" ? String(va).localeCompare(String(vb)) : va - vb;
  return dir === "asc" ? order : -order;
}

function AgentTable({ data, showCost }: { data: SessionDetailResponse; showCost: boolean }): JSX.Element {
  const [sort, setSort] = useState<AgentSort>("started");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  // Hiding cost hides its column, so don't keep sorting by it.
  const sortKey = sort === "cost" && !showCost ? "started" : sort;
  const toggleSort = (key: AgentSort): void => {
    if (sortKey === key) setDir(dir === "desc" ? "asc" : "desc");
    else {
      setSort(key);
      setDir("desc");
    }
  };

  const s = data.session;
  const byParent = new Map<string | null, AgentRow[]>();
  for (const a of data.agents) {
    const key = a.parentAgentId ?? null;
    const list = byParent.get(key) ?? [];
    list.push(a);
    byParent.set(key, list);
  }
  // Sorting reorders siblings, so every subagent stays directly under the agent that spawned it.
  const subagents = (parent: string | null, depth: number): AgentLine[] =>
    (byParent.get(parent) ?? [])
      .map((a): AgentLine => {
        const type = agentType(a);
        return {
          key: a.agentId,
          depth,
          label: (
            <>
              <span className="agent-type">{type}</span> <span className="muted">{a.description ?? ""}</span>
            </>
          ),
          type,
          usage: a.usage,
          apiCalls: a.apiCalls,
          peakContext: a.peakContext,
          outputTokens: a.outputTokens,
          costUsd: a.costUsd,
          startedAt: a.startedAt,
        };
      })
      .sort((a, b) => compareLines(a, b, sortKey, dir))
      .flatMap((line) => [line, ...subagents(line.key, depth + 1)]);

  const header = (key: AgentSort, label: string, numeric = true): JSX.Element => (
    <th className={numeric ? "num" : undefined} aria-sort={sortKey !== key ? undefined : dir === "desc" ? "descending" : "ascending"}>
      <button className="sortable" onClick={() => toggleSort(key)}>
        {label}
        {sortKey === key && <span className="caret" aria-hidden>{dir === "desc" ? " ▾" : " ▴"}</span>}
      </button>
    </th>
  );

  // The main agent stays pinned on top: it is the root every subagent row hangs under.
  const lines: AgentLine[] = [
    {
      key: "main",
      depth: 0,
      label: <strong>Main agent</strong>,
      type: "main",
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
            {header("agent", "Agent", false)}
            <th>Model</th>
            <th>Effort</th>
            {header("calls", "Calls")}
            {header("peak", "Peak ctx")}
            {header("output", "Output")}
            {showCost && header("cost", "Est. cost")}
            {header("started", "Started")}
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} className={l.depth === 0 ? "main-agent" : undefined}>
              <td style={{ paddingLeft: l.depth * 14 }}>{l.label}</td>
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
  const split = data.agents.length > 0;
  const cells = (r: Row): JSX.Element => (
    <>
      <td className="num">{r.mainCalls || "—"}</td>
      {showCost && <td className="num">{r.mainCalls ? usd(r.mainCost) : "—"}</td>}
      {split && <td className="num">{r.subCalls || "—"}</td>}
      {split && showCost && <td className="num">{r.subCalls ? usd(r.subCost) : "—"}</td>}
      {split && showCost && <td className="num">{usd(totalCost(r))}</td>}
    </>
  );

  return (
    <div className="table-scroll">
      <table className="subtable">
        <thead>
          <tr>
            <th>Model</th>
            <th className="num">{split ? "Main calls" : "Calls"}</th>
            {showCost && <th className="num">{split ? "Main cost" : "Est. cost"}</th>}
            {split && <th className="num">Sub calls</th>}
            {split && showCost && <th className="num">Sub cost</th>}
            {split && showCost && <th className="num">Total</th>}
          </tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.model}>
              <td className="mono">
                {r.model}
                {showCost && totalCost(r) === null && (
                  <span className="badge" title="No known price for this model; it contributes nothing to the totals">
                    unpriced
                  </span>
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

function CopyButton({ text, children }: { text: string; children: ReactNode }): JSX.Element {
  const [result, setResult] = useState<"Copied" | "Could not copy" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 1500);
    return () => window.clearTimeout(timer);
  }, [result]);
  const copy = (): void => void navigator.clipboard.writeText(text).then(() => setResult("Copied"), () => setResult("Could not copy"));
  return (
    <>
      <button className="button" title={text} onClick={copy}>
        <Icon name={result === "Copied" ? "check" : "copy"} size={14} />
        {result ?? children}
      </button>
      <span className="sr" role="status">{result}</span>
    </>
  );
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

function Relative({ row, url }: { row: SessionRow; url: UrlState }): JSX.Element {
  return (
    <a className="relative" href={toUrl({ ...url, session: row.sessionId })} onClick={(e) => follow(e, { session: row.sessionId })}>
      <Status live={row.live} />
      <span className="relative-title">{row.title}</span>
      <span className="muted">{duration(row.activeSeconds)}</span>
    </a>
  );
}

function showInMap(): void {
  navigate({ view: "map", group: "", range: "All" });
  // The address may be the same as before, and the map may have been scrolled since.
  window.dispatchEvent(new Event(SHOW_IN_MAP));
}

/** Who started this session, and what it started in turn. */
function Lineage({ data, url }: { data: SessionDetailResponse; url: UrlState }): JSX.Element {
  const { session: s, parent, children } = data;
  const [open, setOpen] = useState<string | null>(null);
  const linked = s.parentId || s.coordinatorId || children.length > 0;
  return (
    <section>
      <div className="section-head">
        <h3>Relationships</h3>
        {linked && <button className="link" onClick={showInMap}>Show in map</button>}
      </div>
      <dl className="lineage">
        <dt>Origin</dt>
        <dd>
          {parent ? <Relative row={parent} url={url} /> : s.parentId ? "Started by a session whose transcript is no longer on this computer" : originOf(s)}
          {s.coordinatorId && <p className="muted">The coordinator runs in the cloud, so its own transcript is not here.</p>}
        </dd>
        {children.length > 0 && (
          <>
            <dt>Started</dt>
            <dd>
              {foldRepeats(buildForest(children)).map((it) =>
                it.kind === "one" ? (
                  <Relative key={it.node.row.sessionId} row={it.node.row} url={url} />
                ) : (
                  <div key={it.key}>
                    <button className="relative" aria-expanded={open === it.key} onClick={() => setOpen(open === it.key ? null : it.key)}>
                      <span className="relative-title">{it.title}</span>
                      <span className="count">{it.nodes.length}</span>
                    </button>
                    {open === it.key && <div className="indent">{it.nodes.map((n) => <Relative key={n.row.sessionId} row={n.row} url={url} />)}</div>}
                  </div>
                ),
              )}
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

/** Close, handing focus back to the session in the view behind so the reader keeps their place. */
function close(): void {
  const origin = document.querySelector<HTMLElement | SVGElement>("main [aria-current='true']");
  navigate({ session: "" });
  origin?.focus({ preventScroll: true });
}

export function Detail({ id, url, showCost, tick }: { id: string; url: UrlState; showCost: boolean; tick: number }): JSX.Element {
  const { data, error, stale, retry } = useLoad(id, () => fetchSession(id), tick);
  const [wide, setWide] = useState(false);

  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollTo(0, 0);
    // Opened from the keyboard: the panel comes after the whole list in tab order.
    if (document.activeElement?.matches(":focus-visible")) panel.current?.focus();
  }, [id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // The jump box closes itself first.
      if (e.key === "Escape" && !isTyping(e) && !document.querySelector("dialog[open]")) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const s = data?.session;
  const facts: [string, ReactNode, ReactNode?][] = s
    ? [
        ["Active time", duration(s.activeSeconds)],
        ["Peak context", tokens(s.peakContext), <Context key="c" peak={s.peakContext} limit={s.contextLimit} />],
        ["Turns", s.userTurns.toLocaleString()],
        ["API calls", s.apiCalls.toLocaleString(), s.rollup.agentCount > 0 && `${s.rollup.apiCalls.toLocaleString()} with subagents`],
        ["Output", tokens(s.outputTokens), s.rollup.agentCount > 0 && `${tokens(s.rollup.outputTokens)} with subagents`],
        ...(showCost && s.rollup.costUsd !== null
          ? [["Est. cost", usd(s.rollup.costUsd), s.rollup.agentCount > 0 && `${usd(s.costUsd)} without subagents`] as [string, ReactNode, ReactNode]]
          : []),
      ]
    : [];

  return (
    <aside className={`inspector${wide ? " wide" : ""}${stale ? " stale" : ""}`} aria-label="Session details" ref={panel} tabIndex={-1}>
      <div className="inspector-bar">
        {s ? <Status live={s.live} label /> : <span />}
        <span>
          <button className="icon-button" onClick={() => setWide(!wide)} aria-label={wide ? "Narrow panel" : "Widen panel"} aria-pressed={wide}>
            <Icon name="expand" />
          </button>
          <button className="icon-button" onClick={close} aria-label="Close details">
            <Icon name="close" />
          </button>
        </span>
      </div>
      {error && !data && <Failed message={error} retry={retry} />}
      {!error && !data && <Skeleton />}
      {data && s && (
        <>
          <h2 className="inspector-title">{s.title}</h2>
          <p className="inspector-meta">
            <span title={s.cwd ?? undefined}>{s.projectGroup}</span>
            {s.project && <span className="project">{s.project.name}</span>}
            {s.gitBranch && <span>{s.gitBranch}</span>}
            {s.liveName && s.liveName !== s.title && <span title="Name of the running session in Claude Code">{s.liveName}</span>}
            <span>
              {absolute(s.startedAt)} to {absolute(s.lastActivityAt)}
            </span>
          </p>
          <div className="actions">
            <CopyButton text={`${s.cwd ? `cd ${shellQuote(s.cwd)} && ` : ""}claude --resume ${shellQuote(s.sessionId)}`}>Copy resume command</CopyButton>
            <CopyButton text={s.filePath}>Copy transcript path</CopyButton>
          </div>

          <dl className="facts">
            {facts.map(([label, value, note]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
                {note && <small>{note}</small>}
              </div>
            ))}
          </dl>
          {showCost && s.rollup.costUsd !== null && <p className="muted small">Costs use API list prices. They are not your bill.</p>}

          <Lineage key={`l-${s.sessionId}`} data={data} url={url} />

          <section>
            <h3>Context growth</h3>
            {/* Keyed by the loaded session (not the requested id, which changes before its data
                arrives) so hover state never indexes into another session's series. */}
            <ContextSpark key={s.sessionId} series={data.series} errors={data.errors} agents={data.agents} limit={data.contextLimit} />
          </section>

          <section>
            <h3>Spend by model</h3>
            <SpendByModel data={data} showCost={showCost} />
          </section>

          {/* Last: the only section that grows with the session. */}
          <section>
            <h3>{data.agents.length ? `Main agent and ${plural(data.agents.length, "subagent")}` : "Agent"}</h3>
            <AgentTable data={data} showCost={showCost} />
          </section>

          <p className="muted small">
            Claude Code {s.ccVersion ?? "version unknown"} · {s.sessionId}
          </p>
        </>
      )}
    </aside>
  );
}

const agentType = (a: AgentRow): string => a.agentType ?? "agent";

type ApiErrors = SessionDetailResponse["errors"];

/** Per-call context occupancy — makes compaction points and context bloat visible. */
function ContextSpark({
  series,
  errors,
  agents,
  limit,
}: {
  series: SessionDetailResponse["series"];
  errors: ApiErrors;
  agents: AgentRow[];
  limit: number;
}): JSX.Element {
  const [hover, setHover] = useState<number | null>(null);
  const { show, hide, node } = useTooltip();
  const who = useMemo(() => {
    const names = new Map(agents.map((a) => [a.agentId, `${agentType(a)} ${a.description ?? ""}`.trim()]));
    return (err: ApiErrors[number]): string => (err.agentId === null ? "Main agent" : names.get(err.agentId) ?? "agent");
  }, [agents]);
  // The x-axis is request order, so an error sits between the requests on either side of it.
  // Errors between the same two requests (retries, a burst of limit hits) share one tick.
  // Both arrays are sorted by time, so one merged pass places them all.
  const errorTicks = useMemo(() => {
    const ticks = new Map<number, ApiErrors>();
    let after = 0;
    for (const err of errors) {
      while (after < series.length && series[after]!.ts <= err.ts) after++;
      const i = after === series.length ? series.length - 1 : Math.max(0, after - 0.5);
      ticks.set(i, [...(ticks.get(i) ?? []), err]);
    }
    return ticks;
  }, [series, errors]);

  const errorCount = errors.length > 0 && (
    <span className="spark-error-count">
      {" "}
      · {errors.length} API error{errors.length === 1 ? "" : "s"}
    </span>
  );
  if (series.length < 2) {
    // A session that failed on its first prompts is where the errors matter most, so list them.
    return (
      <>
        <p className="muted pad">Not enough requests to plot.{errorCount}</p>
        {errors.length > 0 && (
          <ul className="spark-error-list small">
            {errors.map((err, i) => (
              <li key={i}>
                <span className="muted">{absolute(err.ts)}</span> {who(err)}: {err.text}
              </li>
            ))}
          </ul>
        )}
      </>
    );
  }
  const w = 640;
  const h = 120;
  const peak = Math.max(...series.map((p) => p.context_tokens));
  // A floor on the y-scale keeps a small session from looking like it filled the window.
  const max = Math.max(limit * 0.25, peak);
  const x = (i: number): number => (i / (series.length - 1)) * w;
  const y = (i: number): number => h - (series[i]!.context_tokens / max) * h;
  const points = series.map((_, i) => `${x(i)},${y(i)}`).join(" ");

  const clamp = (i: number): number => Math.min(series.length - 1, Math.max(0, i));
  const showAt = (i: number, anchor: { clientX: number; clientY: number }): void => {
    const p = series[i]!;
    const change = i > 0 ? p.context_tokens - series[i - 1]!.context_tokens : 0;
    setHover(i);
    show(anchor, `Request ${i + 1} of ${series.length} · ${absolute(p.ts)}`, [
      // Each request against its own model's window: a mid-session model switch changes the limit.
      { label: "Context", value: `${p.context_tokens.toLocaleString()} (${((p.context_tokens / p.context_limit) * 100).toFixed(1)}%)` },
      { label: "Change", value: i === 0 ? "—" : `${change < 0 ? "−" : "+"}${Math.abs(change).toLocaleString()}` },
      { label: "Output", value: p.output_tokens.toLocaleString() },
      { label: "Model", value: p.model ?? "unknown" },
    ]);
  };
  const onMove = (e: React.MouseEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    showAt(clamp(Math.round(((e.clientX - rect.left) / rect.width) * (series.length - 1))), e);
  };
  // Keyboard: focus reads the latest request, arrows step through the rest.
  const anchorOf = (el: HTMLElement, i: number): { clientX: number; clientY: number } => {
    const rect = el.getBoundingClientRect();
    return { clientX: rect.left + (x(i) / w) * rect.width, clientY: rect.top };
  };
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = clamp((hover ?? series.length - 1) + step);
    showAt(i, anchorOf(e.currentTarget, i));
  };
  const onLeave = (): void => {
    setHover(null);
    hide();
  };

  const MAX_ERRORS_SHOWN = 5;
  const showErrors = (e: { clientX: number; clientY: number }, group: ApiErrors): void => {
    setHover(null);
    const rows = group.slice(0, MAX_ERRORS_SHOWN).map((err) => ({ label: absolute(err.ts), value: `${who(err)}: ${err.text}` }));
    if (group.length > MAX_ERRORS_SHOWN) rows.push({ label: `+${group.length - MAX_ERRORS_SHOWN} more`, value: "" });
    show(e, group.length === 1 ? "API error" : `${group.length} API errors`, rows);
  };

  // The label, hover dot and error ticks live outside the SVG: preserveAspectRatio="none" would stretch them.
  return (
    <>
      <p className="muted small">
        {tokens(peak)} peak · limit {tokens(limit)}
        {errorCount}
      </p>
      <div
        className="spark-wrap"
        tabIndex={0}
        onMouseMove={onMove}
        onMouseLeave={onLeave}
        onFocus={(e) => showAt(series.length - 1, anchorOf(e.currentTarget, series.length - 1))}
        onBlur={onLeave}
        onKeyDown={onKey}
      >
        <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label="Context tokens per request">
          <polygon points={`0,${h} ${points} ${w},${h}`} className="spark-area" />
          <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          {hover !== null && (
            <line x1={x(hover)} x2={x(hover)} y1={0} y2={h} className="spark-guide" vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {hover !== null && (
          <span className="spark-dot" style={{ left: `${(x(hover) / w) * 100}%`, top: `${(y(hover) / h) * 100}%` }} />
        )}
        {[...errorTicks].map(([i, group]) => (
          <span
            key={i}
            className="spark-error"
            style={{ left: `${(x(i) / w) * 100}%` }}
            tabIndex={0}
            aria-label={group.map((err) => `API error: ${err.text}`).join("; ")}
            // Stop the plot's own handlers from replacing this tooltip with the nearest request.
            onMouseMove={(e) => {
              e.stopPropagation();
              showErrors(e, group);
            }}
            onFocus={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              showErrors({ clientX: r.left, clientY: r.top }, group);
            }}
            onKeyDown={(e) => e.stopPropagation()}
          />
        ))}
      </div>
      {node}
    </>
  );
}
