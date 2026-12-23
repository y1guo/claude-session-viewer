import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { DaysResponse, MetricsResponse, ShapesResponse } from "../../shared/deep.js";
import type { SessionRow } from "../../shared/types.js";
import { Choice } from "../Choice.js";
import { useApi, useApp, type Source } from "../data.js";
import { TERMS } from "../glossary.js";
import { clock, dayName, exact, plural, relative, tokens, usd } from "../format.js";
import { useWidth } from "../Landscape.js";
import { metricFigures, MetricHeads, Metrics, useColumns } from "../Metrics.js";
import { useKept } from "../route.js";
import { Empty, Head, Loading, Problem, Say, scaleText, sessionLink, Shape, SourceButton, State, tallness } from "../ui.js";

const SORTS = [
  ["recent", "Newest first"], ["cost", "Highest cost"], ["rebuilt", "Most rebuilding"], ["compactions", "Most compactions"], ["peak", "Largest peak context"], ["active", "Longest active time"],
] as const;
const source = (showCost: boolean, plain: boolean): Source => ({
  title: "Every session, and when it ran",
  figures: [
    { tag: "Recorded", name: "Ridges", how: "The number of calls to Claude in each quarter of an hour, agents included, smoothed a little for the drawing. The label counts the hour you point at exactly." },
    TERMS.heights,
    { tag: "Estimated", name: "Colors", how: "Each call’s exact total divided between tool results, the conversation, and the setup, by length." },
    ...metricFigures(showCost, plain),
  ],
});
/** On a narrow screen the drawing goes under the name. The heights are those in styles.css. */
const narrow = matchMedia("(max-width: 1080px)");
const heights = (): { row: number; drawing: number } => (narrow.matches ? { row: 92, drawing: 28 } : { row: 72, drawing: 46 });
interface Window { from: number; to: number }

export function Sessions(): JSX.Element {
  const { sessions, showCost, plain } = useApp();
  const metrics = useApi<MetricsResponse>("next/metrics", true);
  const columns = useColumns();
  const shapes = useApi<ShapesResponse>("next/shapes", true);
  const days = useApi<DaysResponse>("next/days?days=14", true);
  const [q, setQ] = useKept("q");
  const [group, setGroup] = useKept("project");
  const [order, setOrder] = useKept("order");
  const sort = SORTS.find(([k]) => k === order && (showCost || k !== "cost"))?.[0] ?? "recent";
  const [hour, setHour] = useKept("hour");
  const slot = useMemo((): Window | null => (Number(hour) ? { from: Number(hour), to: Number(hour) + 4 * QUARTER } : null), [hour]);
  const setSlot = (w: Window | null): void => setHour(w ? String(w.from) : "");
  const query = useDeferredValue(q);

  const groups = useMemo(() => {
    const n = new Map<string, number>();
    for (const s of sessions) n.set(s.projectGroup, (n.get(s.projectGroup) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  }, [sessions]);
  const rows = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return sessions
      .filter((s) => (!group || s.projectGroup === group) && (!slot || ((s.startedAt ?? 0) <= slot.to && (s.lastActivityAt ?? 0) >= slot.from)) && words.every((w) => `${s.title} ${s.projectGroup} ${s.gitBranch ?? ""} ${s.sessionId}`.toLowerCase().includes(w)))
      .map((s) => ({ s, by: sort === "recent" ? (s.lastActivityAt ?? 0) : sort === "peak" ? s.peakContext : columns.find((c) => c.key === sort)!.value(s, metrics.data?.[s.sessionId]) }))
      .sort((a, b) => b.by - a.by || (b.s.lastActivityAt ?? 0) - (a.s.lastActivityAt ?? 0))
      .map(({ s }) => s);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `columns` changes with these two only
  }, [sessions, query, group, sort, slot, metrics.data, plain, showCost]);
  const first = Math.min(...sessions.map((s) => s.startedAt ?? Infinity));
  const since = Number.isFinite(first) ? new Date(first).toLocaleDateString(undefined, { month: "long", day: "numeric" }) : "";

  return (
    <>
      <Head title={<Say plain="Sessions">{plural(sessions.length, "session")}{since ? ` since ${since}` : ""}</Say>} aside={<SourceButton source={() => source(showCost, plain)} />}>
        Each ridge below is a day, from midnight to midnight. Press one to see what ran then.
      </Head>
      {days.data ? <Ridges days={days.data} chosen={slot} onChoose={setSlot} /> : days.error ? <Problem text={days.error} retry={days.retry} /> : <Loading what="the last days" />}
      {/* The list waits for what would move it: the drawing above it, and the heights of its rows. */}
      {(days.data || days.error) && (shapes.data || shapes.error) && <>
      <div className="filters">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name, project or branch" aria-label="Filter sessions" />
        <Choice label="Project" value={group} onChange={setGroup} options={[{ value: "", name: "All projects", note: exact(sessions.length) }, ...groups.map(([g, n]) => ({ value: g, name: g, note: exact(n) }))]} />
        <Choice label="Order" value={sort} onChange={(k) => setOrder(k === "recent" ? "" : k)} options={SORTS.filter(([k]) => showCost || k !== "cost").map(([k, name]) => ({ value: k, name: k === "rebuilt" && plain ? "Most from cache" : name }))} />
        {slot && <button className="btn" onClick={() => setSlot(null)}>{`${dayName(slot.from)}, ${clock(slot.from)} to ${clock(slot.to)}  ×`}</button>}
        <span className="mute" role="status">{exact(rows.length)} shown</span>
      </div>
      {shapes.error && <Problem text={shapes.error} retry={shapes.retry} />}
      {metrics.error && <Problem text={metrics.error} retry={metrics.retry} />}
      {rows.length ? (
        <>
          <div className="lanehead stick">
            <button aria-pressed={sort === "recent"} data-tip="Press to put the newest first." onClick={() => setOrder("")}>Last active</button>
            <span className="drawn" data-tip={shapes.data ? `Context, call by call\nEach step is one call, and its height is what was sent. A normal row is full at ${scaleText(shapes.data.scale)}.` : undefined}>{`Context, first call to last${shapes.data ? `, full at ${tokens(shapes.data.scale.full)}` : ""}`}</span>
            <MetricHeads sort={sort} onSort={setOrder} />
          </div>
          <List rows={rows} drawn={shapes.data} metrics={metrics.data} />
        </>
      ) : <Empty>No session matches.</Empty>}
      </>}
    </>
  );
}

/** Only the rows near the screen exist, so thousands of sessions scroll like ten. */
function List({ rows, drawn, metrics }: { rows: SessionRow[]; drawn: ShapesResponse | null; metrics: MetricsResponse | null }): JSX.Element {
  const ref = useRef<HTMLUListElement>(null);
  const [size, setSize] = useState(heights);
  const [view, setView] = useState<[number, number]>([0, 24]);
  const full = drawn?.scale.full ?? 1;
  const talls = useMemo(() => rows.map((s) => tallness(Math.max(0, ...(drawn?.shapes[s.sessionId] ?? []).map((p) => p[0])), full)), [rows, drawn, full]);
  /** Where each row starts, and after the last one, where the list ends. */
  const tops = useMemo(() => {
    const at = [0];
    for (const tall of talls) at.push(at.at(-1)! + Math.round(size.row + (tall - 1) * size.drawing));
    return at;
  }, [talls, size]);
  useEffect(() => {
    const measure = (): void => {
      setSize((s) => (s.row === heights().row ? s : heights()));
      const top = -(ref.current?.getBoundingClientRect().top ?? 0);
      const above = tops.findIndex((t) => t > top);
      const below = tops.findIndex((t) => t > top + window.innerHeight);
      const first = Math.max(0, (above < 0 ? rows.length : above) - 9);
      const last = (below < 0 ? rows.length : below) + 8;
      setView((v) => (v[0] === first && v[1] === last ? v : [first, last]));
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [rows.length, tops]);
  return (
    <ul className="lanes list" ref={ref} style={{ height: tops.at(-1) }}>
      {rows.slice(view[0], view[1]).map((s, k) => {
        const i = view[0] + k;
        return (
          <li key={s.sessionId} style={{ transform: `translateY(${tops[i]!}px)`, height: tops[i + 1]! - tops[i]! }}>
            <a className="lane" {...sessionLink(s.sessionId)}>
              <span>
                <b data-morph="title">{s.title}</b>
                <State of={s}>{`, ${s.projectGroup}, ${relative(s.lastActivityAt)}`}</State>
              </span>
              <Shape points={drawn?.shapes[s.sessionId]} full={full} tall={talls[i]!} />
              <Metrics of={s} more={metrics?.[s.sessionId]} />
            </a>
          </li>
        );
      })}
    </ul>
  );
}

const QUARTER = 15 * 60_000;
const GAP = 25;
const PEAK = 88;

/** The last days drawn as mountain ridges, the newest in front. */
function Ridges({ days, chosen, onChoose }: { days: DaysResponse; chosen: Window | null; onChoose: (w: Window | null) => void }): JSX.Element {
  const { showCost } = useApp();
  const [box, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ row: number; slot: number } | null>(null);
  // Days before the first session would only be flat lines.
  const list = useMemo(() => {
    const first = days.days.findIndex((d) => d.calls.some(Boolean));
    return days.days.slice(first < 0 ? -3 : Math.min(first, days.days.length - 3));
  }, [days]);
  const left = width < 560 ? 0 : 104;
  const inner = Math.max(1, width - left);
  const x = (slot: number): number => left + (slot / 96) * inner;

  const { shapes, lift } = useMemo(() => {
    const smooth = list.map((d) => d.calls.map((_, i) => ((d.calls[i - 1] ?? 0) + 2 * d.calls[i]! + (d.calls[i + 1] ?? 0)) / 4));
    const max = Math.max(1, ...smooth.flat());
    const rise = (v: number): number => (v / max) ** 0.62 * PEAK;
    // Only as much room above the first day as the ridges need.
    const lift = Math.max(6, ...smooth.map((day, row) => rise(Math.max(...day)) - row * GAP));
    const shapes = smooth.map((day, row) => {
      const floor = lift + row * GAP;
      const y = (v: number): number => floor - rise(v);
      let d = `M${left} ${floor}`;
      day.forEach((v, i) => {
        const from = i ? y(day[i - 1]!) : floor;
        const px = i ? x(i - 0.5) : left;
        const mid = (px + x(i + 0.5)) / 2;
        d += `C${mid.toFixed(1)} ${from.toFixed(1)} ${mid.toFixed(1)} ${y(v).toFixed(1)} ${x(i + 0.5).toFixed(1)} ${y(v).toFixed(1)}`;
      });
      return `${d}L${width} ${floor}`;
    });
    return { shapes, lift };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, width, left]);

  const base = (row: number): number => lift + row * GAP;
  const height = base(list.length - 1) + 26;

  const locate = (e: React.PointerEvent | React.MouseEvent): { row: number; slot: number } => {
    const r = box.current!.getBoundingClientRect();
    return {
      row: Math.max(0, Math.min(list.length - 1, Math.round((e.clientY - r.top - base(0) + 6) / GAP))),
      slot: Math.max(0, Math.min(95, Math.floor(((e.clientX - r.left - left) / inner) * 96))),
    };
  };
  const timeOf = (row: number, slot: number): number => new Date(list[row]!.day).setHours(Math.floor(slot / 4), (slot % 4) * 15);
  const choose = (at: { row: number; slot: number }): void => {
    const from = timeOf(at.row, Math.max(0, Math.min(92, at.slot - 1)));
    onChoose(chosen?.from === from ? null : { from, to: from + 4 * QUARTER });
  };
  const h = hover && list[hover.row];
  // One hour around the pointer: a quarter is too thin a slice to aim at.
  const start = hover ? Math.max(0, Math.min(92, hover.slot - 1)) : 0;
  const inHour = (a: number[]): number => a.slice(start, start + 4).reduce((p, v) => p + v, 0);

  return (
    <div
      className="ridges" ref={box} style={{ height }} onPointerMove={(e) => setHover(locate(e))} onPointerLeave={() => setHover(null)}
      tabIndex={0} role="group" aria-label="Activity by hour. Use the arrow keys to move and Enter to choose an hour." onBlur={() => setHover(null)}
      onClick={(e) => choose(locate(e))}
      onKeyDown={(e) => {
        const by = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -4], ArrowRight: [0, 4] }[e.key];
        const at = hover ?? { row: list.length - 1, slot: 49 };
        if (e.key === "Enter" || e.key === " ") choose(at);
        else if (by) setHover({ row: Math.max(0, Math.min(list.length - 1, at.row + by[0]!)), slot: Math.max(1, Math.min(93, at.slot + by[1]!)) });
        else return;
        e.preventDefault();
      }}
    >
      <svg width={width} height={height} aria-hidden="true">
        <defs><linearGradient id="ridge" x1="0" y1="0" x2="0" y2="1"><stop offset="0" className="hi" /><stop offset="1" className="lo" /></linearGradient></defs>
        {list.map((d, row) => (
          <g key={d.day} className={`ridge ${hover?.row === row ? "on" : ""}`} style={{ animationDelay: `${row * 32}ms` }}>
            <path d={shapes[row]} />
            {left > 0 && <text x="0" y={base(row)}>{dayName(d.day)}</text>}
          </g>
        ))}
        {h && <line className="ghost" x1={x(start)} x2={x(start + 4)} y1={base(hover.row) + 1.5} y2={base(hover.row) + 1.5} />}
        {[0, 6, 12, 18, 24].map((t) => <text key={t} className="hour" x={x(t * 4)} y={height - 3} textAnchor={t === 0 ? "start" : t === 24 ? "end" : "middle"}>{`${String(t).padStart(2, "0")}:00`}</text>)}
      </svg>
      {h && (
        <div className="tip" role="status" style={{ left: Math.max(0, Math.min(width - 236, x(hover.slot) + 14)), top: Math.max(0, base(hover.row) - 84) }}>
          <b>{`${dayName(h.day)}, ${clock(timeOf(hover.row, start))} to ${clock(timeOf(hover.row, start) + 4 * QUARTER)}`}</b>
          <span>{inHour(h.calls) ? `${plural(inHour(h.calls), "call")}${showCost ? `, ${usd(inHour(h.cost))}` : ""}` : "Nothing ran"}</span>
        </div>
      )}
    </div>
  );
}
