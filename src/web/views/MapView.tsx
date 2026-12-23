import { useMemo, useState } from "react";
import { fetchLineage, useLoad } from "../api.js";
import { absolute, duration, plural, usd } from "../format.js";
import { buildMap, isFolded, layoutTree, type MapNode, type Placed } from "../tree.js";
import { Failed, Icon, Page, pickRange, RangePicker, rangeStart, Skeleton, Status, useToggled } from "../ui.js";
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
  if (node.kind === "session") return node.row.title ?? node.row.sessionId;
  if (node.kind === "agent") return node.agent.description ?? node.agent.agentType ?? "Subagent";
  if (node.kind === "project") return node.name;
  return node.kind === "agents" ? plural(node.count, "subagent") : node.title;
}

function Node({ node, url, showCost, folded, toggle }: { node: MapNode; url: UrlState; showCost: boolean; folded: boolean; toggle: () => void }): JSX.Element {
  const expander = node.children.length > 0 && (
    <button className="node-fold" aria-expanded={!folded} aria-label={`${node.children.length} started by ${nameOf(node)}`} onClick={toggle}>
      {folded ? node.children.length : <Icon name="chevron" size={12} />}
    </button>
  );
  if (node.kind === "session") {
    const r = node.row;
    const facts = [duration(r.activeSeconds), showCost ? usd(r.rollup.costUsd) : null, absolute(r.startedAt)].filter(Boolean).join(" · ");
    return (
      <>
        <a className={`node node-session${url.session === r.sessionId ? " selected" : ""}`} href={toUrl({ ...url, session: r.sessionId })} onClick={(e) => follow(e, { session: r.sessionId })} title={r.title ?? undefined} aria-current={url.session === r.sessionId || undefined}>
          <span className="node-title"><Status live={r.live} /><span>{r.title}</span></span>
          <span className="node-sub">{facts}</span>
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
        <div className="node node-agent" title={a.description ?? undefined}>
          <span className="node-title"><span>{nameOf(node)}</span></span>
          <span className="node-sub">{[a.agentType, time, showCost ? usd(a.costUsd) : null].filter(Boolean).join(" · ")}</span>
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

function Tree({ root, url, showCost, toggled, toggle }: { root: MapNode; url: UrlState; showCost: boolean; toggled: ReadonlySet<string>; toggle: (id: string) => void }): JSX.Element {
  const { placed, rows } = useMemo(() => layoutTree(root, toggled), [root, toggled]);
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
          <Node node={p.node} url={url} showCost={showCost} folded={isFolded(p.node, toggled)} toggle={() => toggle(p.node.id)} />
        </div>
      ))}
    </div>
  );
}

export default function MapView({ url, showCost, tick }: { url: UrlState; showCost: boolean; tick: number }): JSX.Element {
  const range = pickRange(RANGES, url.range, "7d");
  const [agentOnly, setAgentOnly] = useState(false);
  const [toggled, toggle] = useToggled();
  const { data, error, stale, retry } = useLoad(`${range}|${url.group}`, () => fetchLineage({ from: rangeStart(range), group: url.group }), tick);
  const trees = useMemo(() => (data ? buildMap(data.sessions, agentOnly) : []), [data, agentOnly]);

  return (
    <Page
      title="Map"
      note={data ? `Which session started which.${data.unlinked ? ` ${plural(data.unlinked, "session")} recorded no link and ${data.unlinked === 1 ? "is" : "are"} not drawn.` : ""}` : "\u00a0"}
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
              <Tree key={t.id} root={t} url={url} showCost={showCost} toggled={toggled} toggle={toggle} />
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
