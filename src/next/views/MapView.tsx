import { useMemo, useState } from "react";
import type { LineageResponse, LineageSession } from "../../shared/types.js";
import { useApi, useApp, type Source } from "../data.js";
import { plural, relative, usd } from "../format.js";
import { HEIGHT, NODE, layout, type Edge } from "../layout.js";
import { sessionUrl, setParams } from "../route.js";
import { Empty, Fact, Head, Loading, linkTo, Problem, Say, Segments, sessionLink, SourceButton, State } from "../ui.js";

const RANGES = [["1", "1 day"], ["7", "7 days"], ["30", "30 days"], ["all", "All"]] as [string, string][];
/** The start of a range that ends now; 1 stands for the beginning. */
export const rangeStart = (range: string): number => (range === "all" ? 1 : Date.now() - Number(range) * 86_400_000);
export const Ranges = ({ value, fallback }: { value: string; fallback: string }): JSX.Element => <Segments label="Time range" value={value} options={RANGES} onChange={(r) => setParams({ range: r === fallback ? null : r, day: null })} />;

const source = (showCost: boolean): Source => ({
  title: "Which session started which",
  figures: [
    { tag: "Recorded", name: "Started by a session", how: "Claude Code can note in a transcript which session’s command started it. It does not do so every time, so a session without a line may still have been started by another." },
    { tag: "Recorded", name: "Started by a project", how: "The message that opened the session names the project whose coordinator sent it. The coordinator runs in the cloud and has no transcript here." },
    { tag: "Recorded", name: "Agents", how: "Each agent has a transcript of its own, inside the folder of the session that started it. One dot is one agent." },
    ...(showCost ? [{ tag: "Calculated" as const, name: "Width of a line, size of a dot", how: "What the session cost with its agents, and what the agent cost, at API list prices." }] : []),
  ],
});

export function MapView({ params }: { params: URLSearchParams }): JSX.Element {
  const { showCost } = useApp();
  const range = params.get("range") ?? "7";
  const answer = useApi<LineageResponse>(`lineage/${range}`, true, () => `lineage?from=${rangeStart(range)}`);
  const [near, setNear] = useState<string | null>(null);
  const d = answer.data;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const map = useMemo(() => layout(d?.sessions ?? [], open), [d, open]);
  const fold = (key: string): void => setOpen((o) => {
    const n = new Set(o);
    if (!n.delete(key)) n.add(key);
    return n;
  });
  const kin = useMemo(() => (near ? kinOf(near, map.edges) : null), [near, map]);
  const agents = d?.sessions.reduce((n, s) => n + s.agents.length, 0) ?? 0;
  const most = Math.max(0.01, ...map.edges.map((e) => e.weight));

  return (
    <>
      <Head
        title={<Say plain="Recorded links between sessions">Who started whom</Say>}
        aside={<>
          <Fact name="Linked sessions" tip="Sessions that started another one, or were started by one.">{d?.sessions.length ?? "…"}</Fact>
          <Fact name="Agents" tip="Helpers that a session started inside itself. Each has a transcript of its own.">{agents}</Fact>
          <SourceButton source={() => source(showCost)} />
        </>}
      >
        Each session follows the one that started it. Dots are its agents{showCost ? ", larger when they cost more" : ""}.{d?.unlinked ? ` ${plural(d.unlinked, "more session")} recorded no link and ${d.unlinked === 1 ? "is" : "are"} not drawn.` : ""}
      </Head>
      <div className="filters"><Ranges value={range} fallback="7" /></div>
      {!d ? (answer.error ? <Problem text={answer.error} retry={answer.retry} /> : <Loading what="the map" />) : !d.sessions.length ? <Empty>No session recorded a link in this time.</Empty> : (
        <div className="mapbox" tabIndex={0} role="region" aria-label="Map of sessions">
          <div className={`map ${kin ? "near" : ""}`} style={{ width: map.width, height: map.height }}>
            <svg width={map.width} height={map.height} aria-hidden="true">
              {map.edges.map((e) => {
                const x1 = e.from.x + NODE;
                const y1 = e.from.y + HEIGHT / 2;
                const y2 = e.to.y + HEIGHT / 2;
                return <path key={e.to.key} className={kin?.has(e.to.key) && kin.has(e.from.key) ? "on" : ""} d={`M${x1} ${y1}C${x1 + 34} ${y1} ${e.to.x - 34} ${y2} ${e.to.x} ${y2}`} strokeWidth={showCost ? 1.5 + 7 * Math.sqrt(e.weight / most) : 2} />;
              })}
            </svg>
            {map.nodes.map((n) => (
              <div key={n.key} className={`node ${n.session ? "" : n.fold ? "fold" : "cloud"} ${kin?.has(n.key) ? "on" : ""}`} style={{ left: n.x, top: n.y, width: NODE, height: HEIGHT }} onPointerEnter={() => setNear(n.key)} onPointerLeave={() => setNear(null)}>
                {n.fold ? (
                  <button onClick={() => fold(n.fold!.of)}><b>{n.fold.open ? "Show fewer" : `${n.fold.count} more`}</b>{!n.fold.open && showCost && <span className="mute small">{`${usd(n.fold.cost)} together`}</span>}</button>
                ) : n.session ? (
                  <>
                    <a {...sessionLink(n.session.sessionId)}>
                      <b data-morph="title">{n.name}</b>
                      <State of={n.session}>{`, ${relative(n.session.lastActivityAt)}${showCost && n.session.rollup.costUsd !== null ? `, ${usd(n.session.rollup.costUsd)}` : ""}`}</State>
                    </a>
                    {n.session.agents.length > 0 && <Dots s={n.session} />}
                  </>
                ) : (
                  <div><b>{n.name}</b><span className="mute small">{`Project in the cloud, ${plural(n.count, "session")} here`}</span></div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/** A session with everyone before it and everyone after it. */
function kinOf(key: string, edges: Edge[]): Set<string> {
  const out = new Set([key]);
  for (let at: string | undefined = key; at; ) {
    at = edges.find((e) => e.to.key === at)?.from.key;
    if (!at || out.has(at)) break;
    out.add(at);
  }
  const queue = [key];
  for (let at = queue.pop(); at; at = queue.pop()) {
    for (const e of edges) {
      if (e.from.key !== at || out.has(e.to.key)) continue;
      out.add(e.to.key);
      queue.push(e.to.key);
    }
  }
  return out;
}

const DOTS = 14;
function Dots({ s }: { s: LineageSession }): JSX.Element {
  const { showCost } = useApp();
  const weight = (a: LineageSession["agents"][number]): number => (showCost ? (a.costUsd ?? 0) : a.apiCalls);
  const list = [...s.agents].sort((a, b) => weight(b) - weight(a));
  const most = Math.max(0.01, list[0]?.costUsd ?? 0);
  const size = (a: LineageSession["agents"][number]): number => (showCost ? 5 + 8 * Math.sqrt((a.costUsd ?? 0) / most) : 9);
  return (
    <span className="dots">
      {list.slice(0, DOTS).map((a) => (
        <a key={a.agentId} {...linkTo(sessionUrl(s.sessionId, { agent: a.agentId }))} data-tip={`${a.description ?? a.agentType ?? "Agent"}, ${plural(a.apiCalls, "call")}${!showCost || a.costUsd === null ? "" : `, ${usd(a.costUsd)}`}`} aria-label={a.description ?? "Agent"}>
          <i style={{ width: size(a), height: size(a) }} />
        </a>
      ))}
      {list.length > DOTS && <span className="mute small">{`+${list.length - DOTS}`}</span>}
    </span>
  );
}
