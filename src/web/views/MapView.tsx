import { useEffect, useMemo, useRef, useState } from "react";
import { fetchLineage, useLoad } from "../api.js";
import { absolute, duration, plural, usd } from "../format.js";
import { buildMap, isFolded, layoutTree, pathTo, type Choices, type MapNode, type Placed } from "../tree.js";
import { Failed, Icon, Page, pickRange, RangePicker, rangeStart, SHOW_IN_MAP, Skeleton, Status, useChoices } from "../ui.js";
import { follow, toUrl, type UrlState } from "../url.js";

const RANGES = ["24h", "7d", "30d", "All"] as const;
const NODE_W = 248;
const NODE_H = 50;
const COL = NODE_W + 56;
const ROW = NODE_H + 10;

/** Parent's right edge, along to the gutter, down it, and into the child, with one soft corner. */
function edgePath(p: Placed, c: Placed): string {
  const x0 = p.depth * COL + NODE_W;
  const y0 = p.row * ROW + NODE_H / 2;
  const x1 = c.depth * COL;
  const y1 = c.row * ROW + NODE_H / 2;
  if (y0 === y1) return `M${x0} ${y0}H${x1}`;
  const mid = x0 + 28;
  return `M${x0} ${y0}H${mid - 10}Q${mid} ${y0} ${mid} ${y0 + 10}V${y1 - 10}Q${mid} ${y1} ${mid + 10} ${y1}H${x1}`;
}

function nameOf(node: MapNode): string {
  if (node.kind === "session") return node.row.title;
  if (node.kind === "agent") return node.agent.description ?? node.agent.agentType ?? "Subagent";
  if (node.kind === "project") return node.name;
  if (node.kind === "missing") return "Session not on this computer";
  return node.kind === "agents" ? plural(node.count, "subagent") : node.title;
}

/** Short values in a row, each with its name on hover and for screen readers. */
function Facts({ of }: { of: ([string, string] | false | null | "")[] }): JSX.Element {
  const facts = of.filter((f): f is [string, string] => Boolean(f));
  return (
    <span className="node-sub">
      {facts.map(([label, value], i) => (
        <span key={label} title={label}>{i > 0 && " · "}<span className="sr">{label} </span>{value}</span>
      ))}
    </span>
  );
}

function Node({ node, url, showCost, folded, toggle }: { node: MapNode; url: UrlState; showCost: boolean; folded: boolean; toggle: () => void }): JSX.Element {
  const expander = node.children.length > 0 && (
    <button className="node-fold" aria-expanded={!folded} aria-label={`${node.children.length} started by ${nameOf(node)}`} onClick={toggle}>
      {folded ? node.children.length : <Icon name="chevron" size={12} />}
    </button>
  );
  if (node.kind === "session") {
    const r = node.row;
    return (
      <>
        <a className={`node node-session${url.session === r.sessionId ? " selected" : ""}`} href={toUrl({ ...url, session: r.sessionId })} onClick={(e) => follow(e, { session: r.sessionId })} title={r.title} aria-current={url.session === r.sessionId || undefined}>
          <span className="node-title"><Status live={r.live} /><span>{r.title}</span></span>
          <Facts of={[["Active time", duration(r.activeSeconds)], showCost && ["Est. cost with subagents", usd(r.rollup.costUsd)], ["Started", absolute(r.startedAt)]]} />
        </a>
        {expander}
      </>
    );
  }
  if (node.kind === "agent") {
    const a = node.agent;
    const time = a.startedAt && a.lastActivityAt ? duration((a.lastActivityAt - a.startedAt) / 1000) : "—";
    return (
      <>
        <div className="node node-agent" title={nameOf(node)}>
          <span className="node-title"><span>{nameOf(node)}</span></span>
          <Facts of={[a.agentType && ["Type", a.agentType], ["Time from start to finish", time], showCost && ["Est. cost, already in its session's", usd(a.costUsd)]]} />
        </div>
        {expander}
      </>
    );
  }
  if (node.kind === "missing") {
    return (
      <>
        <div className="node node-missing">
          <span className="node-title"><span>{nameOf(node)}</span></span>
          <span className="node-sub">Transcript deleted or kept elsewhere</span>
        </div>
        {expander}
      </>
    );
  }
  if (node.kind === "project") {
    return (
      <>
        <div className="node node-project">
          <span className="node-title"><Icon name="cloud" size={14} /><span>{node.name}</span></span>
          <span className="node-sub">Project coordinator, in the cloud</span>
        </div>
        {expander}
      </>
    );
  }
  const sub = node.kind === "agents" ? node.types : `${node.children.length} sessions with this name`;
  return (
    <button className={`node node-${node.kind}`} aria-expanded={!folded} onClick={toggle} title={sub}>
      <span className="node-title">{node.kind === "agents" && <Icon name="agents" size={14} />}<span>{nameOf(node)}</span></span>
      <span className="node-sub">{sub}</span>
    </button>
  );
}

function Tree({ root, url, showCost, choices, choose }: { root: MapNode; url: UrlState; showCost: boolean; choices: Choices; choose: (id: string, open: boolean) => void }): JSX.Element {
  const { placed, rows } = useMemo(() => layoutTree(root, choices), [root, choices]);
  const width = (Math.max(...placed.map((p) => p.depth)) + 1) * COL;
  const height = rows * ROW;
  return (
    <div className="tree" style={{ width, height }}>
      <svg width={width} height={height} aria-hidden>
        {placed.map((p) => p.parent && <path key={p.node.id} d={edgePath(p.parent, p)} className={p.parent.node.kind === "project" ? "edge cloud" : "edge"} />)}
      </svg>
      {placed.map((p) => (
        <div key={p.node.id} className="place" style={{ left: p.depth * COL, top: p.row * ROW, width: NODE_W, height: NODE_H }}>
          {/* The lines say this to the eye only. */}
          {p.parent && <span className="sr">Started by {nameOf(p.parent.node)}: </span>}
          <Node node={p.node} url={url} showCost={showCost} folded={isFolded(p.node, choices)} toggle={() => choose(p.node.id, isFolded(p.node, choices))} />
        </div>
      ))}
    </div>
  );
}

export default function MapView({ url, showCost, tick }: { url: UrlState; showCost: boolean; tick: number }): JSX.Element {
  const range = pickRange(RANGES, url.range, "7d");
  const [agentOnly, setAgentOnly] = useState(false);
  const [choices, choose] = useChoices();
  const { data, error, stale, retry } = useLoad(`${range}|${url.group}`, () => fetchLineage({ from: rangeStart(range), group: url.group }), tick);
  const all = useMemo(() => (data ? buildMap(data.sessions, true) : []), [data]);
  const linked = useMemo(() => (data ? buildMap(data.sessions, false) : []), [data]);
  const trees = agentOnly ? all : linked;
  const agentOnlyHidden = all.length - trees.length;

  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const again = (): void => setAsked((n) => n + 1);
    window.addEventListener(SHOW_IN_MAP, again);
    return () => window.removeEventListener(SHOW_IN_MAP, again);
  }, []);
  // Bring the selected session into view once each time it is chosen, not on every refresh.
  const shownFor = useRef("");
  useEffect(() => {
    const target = url.session && `${url.session}|${range}|${url.group}|${asked}`;
    if (!target) shownFor.current = "";
    if (!target || !data || stale || shownFor.current === target) return;
    const folded = trees.flatMap((t) => pathTo(t, url.session) ?? []).filter((n) => isFolded(n, choices));
    folded.forEach((n) => choose(n.id, true));
    if (folded.length) return; // comes back here once they are open
    const node = document.querySelector(".node-session.selected");
    if (!node) return;
    shownFor.current = target;
    // In a small window the details cover the right side.
    const inline = window.matchMedia("(max-width: 1100px)").matches ? "start" : "nearest";
    node.scrollIntoView({ block: "nearest", inline });
  });

  const notes = data
    ? [
        "Which session started which.",
        data.unlinked && `${plural(data.unlinked, "session")} recorded no link and ${data.unlinked === 1 ? "is" : "are"} not drawn.`,
        agentOnlyHidden && `${agentOnlyHidden} more only used subagents.`,
        showCost && "Costs include subagents and use API list prices, not your bill.",
      ].filter(Boolean).join(" ")
    : "\u00a0";

  return (
    <Page
      title="Map"
      note={notes}
      tools={
        <>
          <label className="check">
            <input type="checkbox" checked={agentOnly} onChange={(e) => setAgentOnly(e.target.checked)} />
            Include sessions with only subagents
          </label>
          <RangePicker options={RANGES} value={range} />
        </>
      }
    >
      {error && !data && <Failed message={error} retry={retry} />}
      {!error && !data && <Skeleton />}
      {data && trees.length === 0 && (
        <div className="empty">
          <strong>No session started another in this range</strong>
          <p>Try a longer time range, or include sessions that only used subagents.</p>
        </div>
      )}
      {trees.length > 0 && (
        <>
          <div className={`map${stale ? " stale" : ""}`}>
            {trees.map((t) => (
              <Tree key={t.id} root={t} url={url} showCost={showCost} choices={choices} choose={choose} />
            ))}
          </div>
          <div className="legend">
            <span><svg width="28" height="8" aria-hidden><path d="M0 4H28" className="edge" /></svg>Started by the session on its left</span>
            <span><svg width="28" height="8" aria-hidden><path d="M0 4H28" className="edge cloud" /></svg>Started by a cloud coordinator, whose own transcript is not on this computer</span>
          </div>
        </>
      )}
    </Page>
  );
}
