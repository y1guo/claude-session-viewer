import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Marks } from "../Time.js";
import { BAR, CanvasBar, EDGE, forBrowser, MARKS, MiniMap, ownKey, useCanvas, type Canvas } from "../Canvas.js";
import { beside, overlap, type Box, type Camera, type Side } from "../camera.js";
import type { LineageAgent, LineageResponse, LineageSession } from "../../shared/types.js";
import { useApi, useApp, type Source } from "../data.js";
import { dayTime, plural, relative, usd } from "../format.js";
import { layout, type Node, type Plan } from "../layout.js";
import { go, sessionUrl, setParams } from "../route.js";
import { Empty, Fact, Head, Loading, linkTo, Problem, Say, Segments, sessionLink, SourceButton, STATE, State } from "../ui.js";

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
  const answer = useApi<LineageResponse>(`lineage/${range}`, false, () => `lineage?from=${rangeStart(range)}`);
  const d = answer.data;
  // The map fills the width it opens with. It is not arranged anew while the window changes.
  const page = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => setWidth(page.current!.clientWidth), []);
  const agents = d?.sessions.reduce((n, s) => n + s.agents.length, 0) ?? 0;

  return (
    <div className="mappage" ref={page}>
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
      <div className="filters"><Ranges value={range} fallback="7" /><span className="mute small maphint">Drag or scroll to move. Pinch, or hold ⌘ and scroll, to zoom. Double-click a session to open it.</span></div>
      {!d ? (answer.error ? <Problem text={answer.error} retry={answer.retry} /> : <Loading what="the map" />) : !d.sessions.length ? <Empty>No session recorded a link in this time.</Empty> : width > 0 && <Chart key={range} width={width} range={range} sessions={d.sessions} at={params.get("at")} agent={params.get("agent")} />}
    </div>
  );
}

/** Where the map was left, so that Back from a session shows the same place. */
let left: { range: string; plan: Plan; camera: Camera; named: ReadonlySet<string> } | null = null;

const select = (at: string | null, agent: string | null = null): void => setParams({ at, agent });

function Chart({ width, range, sessions, at, agent }: { width: number; range: string; sessions: LineageSession[]; at: string | null; agent: string | null }): JSX.Element {
  const { showCost } = useApp();
  const [before] = useState(() => (left?.range === range ? left : null));
  const [named, setNamed] = useState<ReadonlySet<string>>(() => before?.named ?? new Set());
  const [near, setNear] = useState<string | null>(null);
  const plan = useMemo(() => layout(sessions, named, width - MARKS - 2 * EDGE - 2), [sessions, named, width]);
  const since = useMemo(() => rangeStart(range), [plan]);
  const byKey = useMemo(() => new Map(plan.nodes.map((n) => [n.key, n])), [plan]);
  const chosen = at ? (byKey.get(at) ?? null) : null;
  const canvas = useCanvas(plan, () => before?.camera ?? chosen);

  // When the map is arranged anew, what is selected and in sight, or else in the middle of the view, stays where it is on the screen.
  const last = useRef(before?.plan ?? plan);
  useLayoutEffect(() => {
    const old = last.current;
    last.current = plan;
    if (old === plan) return;
    const c = canvas.now();
    const el = canvas.view.current!;
    const [x, y] = [(el.clientWidth / 2 - c.x) / c.z, (el.clientHeight / 2 - c.y) / c.z];
    const seen = (n: Node): boolean => Math.abs(n.x + n.w / 2 - x) * c.z < el.clientWidth / 2 && Math.abs(n.y + n.h / 2 - y) * c.z < el.clientHeight / 2;
    const off = (n: Node): number => (n.key === at && seen(n) ? -1 : Math.hypot(n.x + n.w / 2 - x, n.y + n.h / 2 - y));
    const anchor = old.nodes.filter((n) => byKey.has(n.key)).sort((a, b) => off(a) - off(b))[0];
    const to = anchor && byKey.get(anchor.key);
    canvas.swap(to ? { ...c, x: c.x + (anchor.x - to.x) * c.z, y: c.y + (anchor.y - to.y) * c.z } : c);
  }, [plan]);
  useEffect(() => () => {
    left = { range, plan: last.current, camera: canvas.now(), named: namedNow.current };
  }, []);
  const namedNow = useRef(named);
  namedNow.current = named;

  const ties = useMemo(() => tiesOf(plan), [plan]);
  const spot = chosen ?? (near ? (byKey.get(near) ?? null) : null);
  const kin = useMemo(() => (spot ? kinOf(spot.key, ties) : null), [spot?.key, plan]);
  const most = Math.max(0.01, ...plan.edges.map((e) => e.weight));

  const nodeOf = (e: { target: EventTarget }): HTMLElement | null => (e.target as Element).closest<HTMLElement>("[data-key]");
  const agentOf = (e: { target: EventTarget }): string | null => (e.target as Element).closest<HTMLElement>("[data-agent]")?.dataset.agent ?? null;
  const open = (id: string, agentId: string | null): void => go(sessionUrl(id, { agent: agentId }));
  const press = (e: MouseEvent): void => {
    if ((e.target as Element).closest("[data-tool]") || forBrowser(e)) return;
    const key = nodeOf(e)?.dataset.key ?? null;
    const agentId = agentOf(e);
    e.preventDefault();
    // A press with the Enter key selects, and the next one opens.
    if (!e.detail && key && key === at && agentId === agent && byKey.get(key)?.session) open(key, agentId);
    else if (key !== at || agentId !== agent) select(key, agentId);
  };
  const twice = (e: MouseEvent): void => {
    const key = nodeOf(e)?.dataset.key;
    if (key && !forBrowser(e) && !(e.target as Element).closest("[data-tool]") && byKey.get(key)?.session) open(key, agentOf(e));
  };
  /** Select from the details, which are then drawn anew: the focus goes to the map. */
  const pick = (n: Node | null): void => {
    canvas.view.current?.focus({ preventScroll: true });
    select(n?.key ?? null);
    if (n) canvas.show(n);
  };
  const center = chosen ? () => canvas.look(chosen, Math.max(1, canvas.now().z)) : null;
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    if (!ownKey(e)) return;
    if (e.key === "Escape" && at) pick(null);
    else if (e.key === "2") center?.();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent): void => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  const list = useCallback((key: string) => setNamed((o) => {
    const n = new Set(o);
    if (!n.delete(key)) n.add(key);
    return n;
  }), []);

  return (
    <div
      ref={canvas.view} className="canvas" tabIndex={0} role="region" aria-label="Map of sessions"
      onClick={press} onDoubleClick={twice}
      onPointerOver={(e) => e.pointerType === "mouse" && canvas.still() && setNear(nodeOf(e)?.dataset.key ?? null)} onPointerLeave={() => setNear(null)}
      onFocus={(e) => {
        const n = e.target.matches(":focus-visible") ? byKey.get(nodeOf(e)?.dataset.key ?? "") : undefined;
        if (n) canvas.show(n);
      }}
    >
      {chosen && <Details key={chosen.key} canvas={canvas} n={chosen} agent={chosen.session?.agents.find((a) => a.agentId === agent) ?? null} from={plan.edges.find((e) => e.to.key === chosen.key || e.to.key === `${chosen.groupOf}+`)?.from ?? null} named={named.has(chosen.key)} onList={list} onPick={pick} />}
      <div ref={canvas.world} className={`map ${chosen ? "near" : ""}`} style={{ width: plan.w, height: plan.h }}>
        {plan.families.map((f) => !f.loose && <div key={f.key} className="tree" style={{ left: f.x, top: f.y, width: f.w, height: f.h }} />)}
        {plan.groups.map((g) => <div key={g.key} className="group" style={{ left: g.x, top: g.y, width: g.w, height: g.h }} />)}
        <svg width={plan.w} height={plan.h} aria-hidden="true">
          {plan.edges.map((e) => {
            const x1 = e.from.x + e.from.w;
            const y1 = e.from.y + 37;
            const y2 = e.to.y + 37;
            const on = kin?.has(e.from.key) && kin.has(e.to.key);
            return <path key={e.to.key} className={on ? "on" : ""} d={`M${x1} ${y1}C${x1 + 34} ${y1} ${e.to.x - 34} ${y2} ${e.to.x} ${y2}`} strokeWidth={showCost ? 1.5 + 7 * Math.sqrt(e.weight / most) : 2} />;
          })}
        </svg>
        {plan.families.map((f) => <div key={f.key} className="family" aria-hidden="true" style={{ left: plan.w, top: f.y }}><b>{f.name}</b><span>{`${f.about ?? plural(f.sessions, "session")}${f.agents ? `, ${plural(f.agents, "agent")}` : ""}${showCost ? `, ${usd(f.cost)}` : ""}`}</span></div>)}
        {plan.nodes.map((n) => <Item key={n.key} n={n} on={kin?.has(n.key) ?? false} chosen={n === chosen} agent={n === chosen ? agent : null} named={named.has(n.key)} showCost={showCost} />)}
      </div>
      <Marks canvas={canvas} plan={plan} since={since} />
      <CanvasBar canvas={canvas} chosen={center} />
      <MiniMap canvas={canvas} size={plan}>
        {plan.families.map((f) => !f.loose && <rect key={`${f.key}-`} className="tree" x={f.x} y={f.y} width={f.w} height={f.h} />)}
        {plan.nodes.map((n) => <rect key={n.key} className={n.session ? STATE[n.session.live].className : "cloud"} data-chosen={n === chosen || undefined} x={n.x} y={n.y} width={n.w} height={n.h} />)}
      </MiniMap>
    </div>
  );
}

const agentName = (a: LineageAgent): string => a.description ?? a.agentType ?? "Agent";
const agentCost = (a: LineageAgent, showCost: boolean): string => `${plural(a.apiCalls, "call")}${!showCost || a.costUsd === null ? "" : `, ${usd(a.costUsd)}`}`;

const Item = memo(function Item({ n, on, chosen, agent, named, showCost }: { n: Node; on: boolean; chosen: boolean; agent: string | null; named: boolean; showCost: boolean }): JSX.Element {
  const s = n.session;
  return (
    <div data-key={n.key} data-live={s ? STATE[s.live].className : undefined} className={`node ${s ? "" : "cloud"} ${on ? "on" : ""} ${chosen ? "chosen" : ""}`} style={{ left: n.x, top: n.y, width: n.w, height: n.h }}>
      {s ? (
        <a {...sessionLink(s.sessionId)} onClick={undefined} className="main" aria-current={chosen || undefined}>
          <b data-morph="title">{n.name}</b>
          <State of={s}>{`, ${relative(s.lastActivityAt)}${showCost && s.rollup.costUsd !== null ? `, ${usd(s.rollup.costUsd)}` : ""}${n.from ? `, ${n.from}` : ""}`}</State>
        </a>
      ) : <button className="main"><b>{n.name}</b><span className="mute small">{`Project in the cloud, ${plural(n.count, "session")} here`}</span></button>}
      {s && s.agents.length > 0 && <Agents s={s} chosen={agent} named={named} showCost={showCost} />}
    </div>
  );
});

function Agents({ s, chosen, named, showCost }: { s: LineageSession; chosen: string | null; named: boolean; showCost: boolean }): JSX.Element {
  const weight = (a: LineageAgent): number => (showCost ? (a.costUsd ?? 0) : a.apiCalls);
  const list = [...s.agents].sort((a, b) => weight(b) - weight(a));
  const most = Math.max(0.01, list[0]?.costUsd ?? 0);
  const size = (a: LineageAgent): number => (showCost ? 5 + 8 * Math.sqrt((a.costUsd ?? 0) / most) : 9);
  return (
    <span className={named ? "dots named" : "dots"}>
      {list.map((a) => (
        <a key={a.agentId} href={sessionUrl(s.sessionId, { agent: a.agentId })} data-agent={a.agentId} tabIndex={named ? 0 : -1} aria-current={a.agentId === chosen || undefined} data-tip={`${agentName(a)}\n${agentCost(a, showCost)}`} aria-label={agentName(a)}>
          <i style={{ width: size(a), height: size(a) }} />
          {named && <span>{agentName(a)}</span>}
        </a>
      ))}
    </span>
  );
}

/** What is selected, in words, next to it. The map itself has no room for them when it is small. */
function Details({ canvas, n, agent, from, named, onList, onPick }: { canvas: Canvas; n: Node; agent: LineageAgent | null; from: Node | null; named: boolean; onList: (key: string) => void; onPick: (n: Node | null) => void }): JSX.Element {
  const { showCost } = useApp();
  const s = n.session;
  const card = useRef<HTMLElement>(null);
  const side = useRef<Side>();
  useLayoutEffect(() => {
    const el = card.current!;
    let size = { w: 0, h: 0 };
    let measured = "";
    let dot: HTMLElement | null | undefined;
    return canvas.onPaint((c, view) => {
      // Its limits come from the size of the canvas.
      if (measured !== (measured = `${view.w} ${view.h}`)) {
        el.style.maxWidth = `${view.w - MARKS - 16}px`;
        size = { w: el.offsetWidth, h: el.offsetHeight };
      }
      const room = { x: MARKS + 8, y: 8, w: view.w - MARKS - 16, h: view.h - BAR - 16 };
      const seen = (b: Box): Box | null => overlap({ x: b.x * c.z + c.x, y: b.y * c.z + c.y, w: b.w * c.z, h: b.h * c.z }, { x: 0, y: 0, ...view });
      const spot = seen(n);
      el.style.visibility = spot ? "" : "hidden";
      if (!spot) return;
      // A session that fills the view has no side with space: then next to the agent, or over its end.
      // The map is drawn after the details, so its dots are not there at first.
      if (agent) dot ??= canvas.world.current?.querySelector<HTMLElement>(`[data-agent="${CSS.escape(agent.agentId)}"]`);
      const near = dot && seen({ x: n.x + dot.offsetLeft, y: n.y + dot.offsetTop, w: dot.offsetWidth, h: dot.offsetHeight });
      const to = beside(spot, size, room, side.current) ?? (near && beside(near, size, room, side.current));
      side.current = to?.side;
      const { x, y } = to ?? { x: room.x + room.w - size.w, y: room.y };
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    });
  }, [canvas, n, agent, named]);
  return (
    <section ref={card} className="chosenbox" data-tool="" data-scrolls="" aria-label="Selected">
      <header><h2>{agent ? agentName(agent) : n.name}</h2><button className="quiet" aria-label="Clear the selection" onClick={() => onPick(null)}>✕</button></header>
      {agent ? <p className="mute small">{`Agent of ${n.name}. ${agentCost(agent, showCost)}${agent.lastActivityAt ? `, ${relative(agent.lastActivityAt)}` : ""}.`}</p>
        : s ? <State of={s}>{`, ${relative(s.lastActivityAt)}${showCost && s.rollup.costUsd !== null ? `, ${usd(s.rollup.costUsd)} with its agents` : ""}`}</State>
          : <p className="mute small">{`A project in the cloud, which has no transcript here. It started ${plural(n.count, "session")} on this computer.`}</p>}
      {!agent && n.from && <p className="small">{`Started by ${n.from}, a project in the cloud.`}</p>}
      {!agent && s?.startedAt && <p className="mute small">{`Started ${dayTime(s.startedAt)}`}</p>}
      {!agent && from && <p className="small">{"Started by "}<button className="link" onClick={() => onPick(from)}>{from.name}</button></p>}
      {s && (
        <div className="row">
          <a className="btn pri" {...linkTo(sessionUrl(s.sessionId, { agent: agent?.agentId }))}>{agent ? "Open agent" : "Open session"}</a>
          {agent ? <button className="btn" onClick={() => onPick(n)}>Its session</button> : s.agents.length > 0 && <button className="btn" onClick={() => onList(n.key)}>{named ? "Show agents as dots" : `Name ${s.agents.length === 1 ? "its agent" : `all ${s.agents.length} agents`}`}</button>}
        </div>
      )}
    </section>
  );
}

interface Ties { before: Map<string, string>; after: Map<string, string[]> }
/** Who comes directly before and after each session. A grid counts as one between its parent and its sessions. */
function tiesOf({ edges, nodes }: Plan): Ties {
  const ties: Ties = { before: new Map(), after: new Map() };
  const tie = (from: string, to: string): void => {
    ties.before.set(to, from);
    ties.after.set(from, [...(ties.after.get(from) ?? []), to]);
  };
  for (const e of edges) tie(e.from.key, e.to.key);
  for (const n of nodes) if (n.groupOf) tie(`${n.groupOf}+`, n.key);
  return ties;
}

/** A session with everyone before it and everyone after it. */
function kinOf(key: string, { before, after }: Ties): Set<string> {
  const out = new Set<string>();
  for (let at: string | undefined = key; at && !out.has(at); at = before.get(at)) out.add(at);
  const queue = [key];
  for (let at = queue.pop(); at; at = queue.pop()) {
    for (const k of after.get(at) ?? []) {
      if (out.has(k)) continue;
      out.add(k);
      queue.push(k);
    }
  }
  return out;
}
