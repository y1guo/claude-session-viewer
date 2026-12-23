import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionRow } from "../../shared/types.js";
import { fetchSessions, useLoad } from "../api.js";
import { absolute, clock, duration, plural, relative, tokens, usd } from "../format.js";
import { buildForest, dayLabel, familyIsOpen, foldRepeats, isOpen, sections, type Item, type TreeNode } from "../tree.js";
import { Context, Failed, Icon, Page, pickRange, RangePicker, rangeStart, Skeleton, Status, useToggled } from "../ui.js";
import { DEFAULTS, follow, navigate, toUrl, type UrlState } from "../url.js";

const RANGES = ["24h", "7d", "30d", "All"] as const;
const PAGE = 300;
/** A family up to this size opens by itself; a bigger one would push the day off screen. */
const AUTO_EXPAND = 4;

const SORTS: Record<string, string> = {
  lastActivity: "Last active",
  started: "Started",
  active: "Active time",
  peak: "Context",
  cost: "Est. cost",
  calls: "API calls",
  turns: "Turns",
  output: "Output",
  agents: "Subagents",
  group: "Folder",
};

/** Sort keys with no column of their own; the last column shows them while they are in use. */
const EXTRA: Record<string, (r: SessionRow) => string> = {
  started: (r) => absolute(r.startedAt),
  calls: (r) => r.apiCalls.toLocaleString(),
  turns: (r) => r.userTurns.toLocaleString(),
  output: (r) => tokens(r.outputTokens),
  agents: (r) => String(r.rollup.agentCount),
};

interface ListProps {
  url: UrlState;
  showCost: boolean;
  toggled: ReadonlySet<string>;
  toggle: (id: string) => void;
  /** Label of the day section being drawn; empty where rows are not grouped by day. */
  day: string;
}

/** The section names the day, so a row says only the time, unless it is from another day. */
function when(ts: number | null, day: string): string {
  return ts && dayLabel(ts, Date.now()) === day ? clock(ts) : absolute(ts);
}

function Row({ row, depth, list, outside = false, flat = false, fold }: {
  row: SessionRow;
  depth: number;
  list: ListProps;
  outside?: boolean;
  flat?: boolean;
  fold?: { open: boolean; label: string };
}): JSX.Element {
  const { url, showCost, toggle } = list;
  const extra = flat ? EXTRA[url.sort] : undefined;
  return (
    <div className={`row${url.session === row.sessionId ? " selected" : ""}${outside ? " outside" : ""}`} style={{ "--depth": depth } as React.CSSProperties}>
      <a href={toUrl({ ...url, session: row.sessionId })} onClick={(e) => follow(e, { session: row.sessionId })} data-row aria-current={url.session === row.sessionId || undefined}>
        <span className="row-name">
          <Status live={row.live} />
          <span className="row-title" title={row.title ?? undefined}>{row.title}</span>
        </span>
        <span className="row-context">
          <span title={row.cwd ?? undefined}>{row.projectGroup}</span>
          {row.project && <span className="project">{row.project.name}</span>}
          {row.rollup.agentCount > 0 && <span>{plural(row.rollup.agentCount, "subagent")}</span>}
          {flat && row.parentId && <span>started by another session</span>}
          {outside && <span>outside this filter</span>}
        </span>
        <span className="cell c-active"><span className="sr">Active time </span>{duration(row.activeSeconds)}</span>
        <span className="cell c-peak"><span className="sr">Peak context </span><Context peak={row.peakContext} limit={row.contextLimit} /></span>
        {showCost && (
          <span className="cell c-cost" title={row.rollup.agentCount > 0 ? `${usd(row.costUsd)} without its subagents` : undefined}>
            <span className="sr">Estimated cost </span>{usd(row.rollup.costUsd)}
          </span>
        )}
        <span className="cell c-when" title={absolute(row.lastActivityAt)}>
          <span className="sr">{extra ? SORTS[url.sort] : "Last active"} </span>
          {extra ? extra(row) : flat || isOpen(row) ? relative(row.lastActivityAt) : when(row.lastActivityAt, list.day)}
        </span>
      </a>
      {fold && (
        <button className="fold" aria-expanded={fold.open} onClick={() => toggle(row.sessionId)}>
          <Icon name="chevron" size={12} />
          {fold.label}
        </button>
      )}
    </div>
  );
}

function Family({ node, depth, list }: { node: TreeNode; depth: number; list: ListProps }): JSX.Element {
  const items = foldRepeats(node.children);
  const id = node.row.sessionId;
  const openByDefault = items.length <= AUTO_EXPAND || node.outside;
  const open = items.length > 0 && openByDefault !== list.toggled.has(id);
  // A closed family must not hide that something inside it is still going.
  const working = !open && node.children.some(familyIsOpen);
  return (
    <li>
      <Row
        row={node.row}
        depth={depth}
        list={list}
        outside={node.outside}
        fold={items.length ? { open, label: `Started ${plural(node.children.length, "session")}${working ? ", some still open" : ""}` } : undefined}
      />
      {open && <Items items={items} depth={depth + 1} list={list} />}
    </li>
  );
}

function Items({ items, depth, list }: { items: Item[]; depth: number; list: ListProps }): JSX.Element {
  return (
    <ul>
      {items.map((it) => {
        if (it.kind === "one") return <Family key={it.node.row.sessionId} node={it.node} depth={depth} list={list} />;
        const open = list.toggled.has(it.key);
        const rows = it.nodes.map((n) => n.row);
        const costs = rows.map((r) => r.rollup.costUsd).filter((c): c is number => c !== null);
        return (
          <li key={it.key}>
            <div className="row" style={{ "--depth": depth } as React.CSSProperties}>
              <button className="run-head" aria-expanded={open} onClick={() => list.toggle(it.key)} data-row>
                <span className="row-name">
                  <span className="row-title">{it.title}</span>
                  <span className="count">{rows.length}</span>
                </span>
                <span className="row-context">
                  <span>{rows[0]!.projectGroup}</span>
                  <span>{open ? "Hide" : "Show"} {rows.length} sessions with this name</span>
                </span>
                <span className="cell c-active">{duration(rows.reduce((n, r) => n + r.activeSeconds, 0))}</span>
                <span className="cell c-peak" />
                {list.showCost && <span className="cell c-cost">{costs.length ? usd(costs.reduce((a, b) => a + b, 0)) : "—"}</span>}
                <span className="cell c-when">{when(Math.max(...rows.map((r) => r.lastActivityAt ?? 0)), list.day)}</span>
              </button>
            </div>
            {open && (
              <ul>
                {it.nodes.map((n) => <li key={n.row.sessionId}><Row row={n.row} depth={depth + 1} list={list} /></li>)}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function Sessions({ url, showCost, open, tick }: { url: UrlState; showCost: boolean; open: SessionRow[]; tick: number }): JSX.Element {
  const range = pickRange(RANGES, url.range, "7d");
  // An address can name a sort this install does not show.
  const sort = Object.hasOwn(SORTS, url.sort) && (showCost || url.sort !== "cost") ? url.sort : DEFAULTS.sort;
  const byTime = sort === DEFAULTS.sort && url.dir === "desc";

  const filter = `${range}|${url.group}|${url.q}`;
  const [page, setPage] = useState({ filter, limit: PAGE });
  const limit = page.filter === filter ? page.limit : PAGE;
  const { data, error, stale, retry } = useLoad(
    `${filter}|${sort}|${url.dir}|${limit}`,
    () => fetchSessions({ from: rangeStart(range), group: url.group, q: url.q, sort, dir: url.dir, limit }),
    tick,
  );

  const [toggled, toggle] = useToggled();
  const list: ListProps = { url: { ...url, sort }, showCost, toggled, toggle, day: "" };

  const days = useMemo(() => {
    if (!data || !byTime) return [];
    // A session left open for longer than the range is still open now.
    const have = new Set(data.sessions.map((r) => r.sessionId));
    const older = url.q ? [] : open.filter((r) => !have.has(r.sessionId) && (!url.group || r.projectGroup === url.group));
    return sections(buildForest([...data.sessions, ...older], data.ancestors), Date.now());
  }, [data, byTime, open, url.q, url.group]);

  // Arrow keys walk the rows, so the list can be read without the mouse.
  const listRef = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: React.KeyboardEvent): void => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    rows[at + step]?.focus();
  };

  const [q, setQ] = useState(url.q);
  useEffect(() => setQ(url.q), [url.q]);
  useEffect(() => {
    const timer = window.setTimeout(() => navigate({ q }, true), 200);
    return () => window.clearTimeout(timer);
  }, [q]);

  const setSort = (key: string): void => navigate({ sort: key, dir: sort === key && url.dir === "desc" ? "asc" : "desc" });
  const head = (key: string, className: string): JSX.Element => (
    <button className={`cell ${className}`} onClick={() => setSort(key)} aria-pressed={sort === key}>
      {SORTS[key]}
      {sort === key && <span aria-label={url.dir === "desc" ? "descending" : "ascending"}>{url.dir === "desc" ? " ↓" : " ↑"}</span>}
    </button>
  );
  // Count what this view covers: `open` spans every folder and knows nothing of the filter.
  const openHere = (url.q ? (data?.sessions ?? []) : open).filter((r) => isOpen(r) && (!url.group || r.projectGroup === url.group)).length;
  const rest = data ? data.total - data.sessions.length : 0;

  return (
    <Page
      title={url.group || "Sessions"}
      note={data ? `${plural(data.total, "session")}${openHere ? `, ${openHere} open now` : ""}${showCost ? ". Costs include subagents and use API list prices, not your bill." : ""}` : "\u00a0"}
      tools={
        <>
          <label className="field">
            <Icon name="search" size={14} />
            <input type="search" placeholder="Filter" aria-label="Filter sessions" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <label className="field">
            <span>Sort</span>
            <select value={sort} onChange={(e) => navigate({ sort: e.target.value, dir: "desc" })}>
              {Object.entries(SORTS)
                .filter(([k]) => showCost || k !== "cost")
                .map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
            </select>
          </label>
          <RangePicker options={RANGES} value={range} />
        </>
      }
    >
      {error && !data && <Failed message={error} retry={retry} />}
      {!error && !data && <Skeleton />}
      {data && (
        <div className={`list${stale ? " stale" : ""}${showCost ? "" : " no-cost"}`} ref={listRef} onKeyDown={onKeyDown}>
          <div className="list-head">
            <span />
            {head("active", "c-active")}
            {head("peak", "c-peak")}
            {showCost && head("cost", "c-cost")}
            {head(EXTRA[sort] ? sort : "lastActivity", "c-when")}
          </div>
          {byTime
            ? days.map((s) => (
                <section key={s.key} aria-label={s.label}>
                  <h2>{s.label}</h2>
                  <Items items={foldRepeats(s.nodes)} depth={0} list={{ ...list, day: s.label }} />
                </section>
              ))
            : data.sessions.map((r) => <Row key={r.sessionId} row={r} depth={0} list={list} flat />)}
          {data.sessions.length === 0 && days.length === 0 && (
            <div className="empty">
              <strong>No sessions match</strong>
              <p>{range === "All" ? "Try a different filter." : "Try a longer time range, or a different filter."}</p>
              <button className="button" onClick={() => navigate({ q: "", group: "", range: "All" })}>Show every session</button>
            </div>
          )}
          {rest > 0 && (
            <button className="button more" onClick={() => setPage({ filter, limit: limit + PAGE })}>
              Show {Math.min(PAGE, rest)} more of {rest.toLocaleString()}
            </button>
          )}
        </div>
      )}
    </Page>
  );
}
