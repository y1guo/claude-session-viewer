import { useEffect, useMemo, useRef, useState } from "react";
import type { LiveStatus, TimelineResponse, TimelineSession } from "../shared/types.js";
import { useTooltip } from "./charts.js";
import { Detail } from "./Detail.js";
import { duration, tokens, usd } from "./format.js";

const RANGES = [
  { label: "6h", ms: 6 * 3600_000 },
  { label: "24h", ms: 24 * 3600_000 },
  { label: "3d", ms: 3 * 24 * 3600_000 },
  { label: "7d", ms: 7 * 24 * 3600_000 },
  { label: "30d", ms: 30 * 24 * 3600_000 },
];

const LANE_H = 16;
const LANE_GAP = 3;
const GROUP_PAD = 26;
const LABEL_W = 170;
/** A session shorter than this still gets a visible bar rather than a hairline. */
const MIN_BAR_PX = 3;

const STATUS_VAR: Record<LiveStatus, string> = {
  busy: "--busy",
  idle: "--idle",
  running: "--running",
  recent: "--recent",
  ended: "--series-1",
};

interface Lane {
  sessions: TimelineSession[];
  /** End of the last bar placed, so the next one can test for overlap. */
  until: number;
}

/**
 * Greedy lane packing: a session goes in the first lane whose last bar ended before it
 * started. Sequential sessions share a lane; concurrent ones stack — which is exactly the
 * parallelism the view exists to show.
 */
function packLanes(sessions: TimelineSession[], minGapMs: number): Lane[] {
  const lanes: Lane[] = [];
  for (const s of [...sessions].sort((a, b) => a.startedAt - b.startedAt)) {
    const lane = lanes.find((l) => l.until + minGapMs <= s.startedAt);
    if (lane) {
      lane.sessions.push(s);
      lane.until = Math.max(lane.until, s.endedAt);
    } else {
      lanes.push({ sessions: [s], until: s.endedAt });
    }
  }
  return lanes;
}

function tickMarks(from: number, to: number): { at: number; label: string }[] {
  const span = to - from;
  const hour = 3600_000;
  const step = span <= 12 * hour ? hour : span <= 3 * 24 * hour ? 6 * hour : span <= 10 * 24 * hour ? 24 * hour : 7 * 24 * hour;
  const out: { at: number; label: string }[] = [];
  const start = Math.ceil(from / step) * step;
  for (let t = start; t <= to; t += step) {
    const d = new Date(t);
    out.push({
      at: t,
      label:
        step < 24 * hour
          ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
          : d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    });
  }
  return out;
}

export default function Activity({ groups, showCost }: { groups: string[]; showCost: boolean }): JSX.Element {
  const [range, setRange] = useState("24h");
  const [group, setGroup] = useState("");
  const [data, setData] = useState<TimelineResponse | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const { show, hide, node } = useTooltip();
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1100);

  useEffect(() => {
    const measure = (): void => setWidth(Math.max(600, boxRef.current?.clientWidth ?? 1100));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const query = useMemo(() => {
    const preset = RANGES.find((r) => r.label === range) ?? RANGES[1]!;
    const p = new URLSearchParams({ from: String(Date.now() - preset.ms), to: String(Date.now()) });
    if (group) p.set("group", group);
    return p.toString();
  }, [range, group]);

  useEffect(() => {
    let cancelled = false;
    setStale(true);
    fetch(`/api/timeline?${query}`)
      .then((r) => r.json() as Promise<TimelineResponse>)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setStale(false);
        }
      })
      .catch((e: unknown) => console.error(e));
    return () => {
      cancelled = true;
    };
  }, [query]);

  const layout = useMemo(() => {
    if (!data) return null;
    const plotW = width - LABEL_W - 16;
    const span = Math.max(1, data.to - data.from);
    const rawX = (t: number): number => LABEL_W + ((t - data.from) / span) * plotW;
    // Sessions that began before the window (or run past it) must be clipped to the plot,
    // not drawn over the group labels at x=0.
    const x = (t: number): number => Math.max(LABEL_W, Math.min(LABEL_W + plotW, rawX(t)));
    // Two bars closer than a few pixels would visually merge; pack them apart instead.
    const minGapMs = (span / plotW) * 4;

    const byGroup = new Map<string, TimelineSession[]>();
    for (const s of data.sessions) {
      const list = byGroup.get(s.projectGroup) ?? [];
      list.push(s);
      byGroup.set(s.projectGroup, list);
    }

    let y = 0;
    const rows = [...byGroup.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([name, sessions]) => {
        const lanes = packLanes(sessions, minGapMs);
        const top = y;
        y += GROUP_PAD + lanes.length * (LANE_H + LANE_GAP);
        return { name, lanes, top, sessions };
      });

    return { rows, height: Math.max(120, y + 10), x, plotW, span };
  }, [data, width]);

  if (!data || !layout) return <p className="pad muted">Loading…</p>;

  const ticks = tickMarks(data.from, data.to);

  return (
    <div ref={boxRef} style={{ opacity: stale ? 0.6 : 1, transition: "opacity 120ms" }}>
      <div className="toolbar">
        <div className="presets" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r.label} className={range === r.label ? "active" : ""} onClick={() => setRange(r.label)}>
              {r.label}
            </button>
          ))}
        </div>
        <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Project group">
          <option value="">All projects</option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
        <span className="muted small">
          {data.sessions.length} sessions
          {data.omitted > 0 && ` · ${data.omitted} older ones not drawn`}
        </span>
      </div>

      <div className="legend">
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: "var(--series-1)" }} /> session
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: "var(--series-3)", height: 4 }} /> subagent
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: "var(--busy)" }} /> busy now
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: "var(--idle)" }} /> idle now
        </span>
      </div>

      <svg
        className="chart timeline"
        viewBox={`0 0 ${width} ${layout.height + 22}`}
        role="img"
        aria-label="Sessions over time, grouped by project"
      >
        {ticks.map((t) => (
          <g key={t.at}>
            <line className="grid-line" x1={layout.x(t.at)} x2={layout.x(t.at)} y1={14} y2={layout.height} />
            <text x={layout.x(t.at)} y={10} textAnchor="middle">
              {t.label}
            </text>
          </g>
        ))}

        {layout.rows.map((row) => (
          <g key={row.name}>
            <text x={0} y={row.top + GROUP_PAD - 6} className="group-label">
              {row.name.length > 19 ? `${row.name.slice(0, 18)}…` : row.name}
            </text>
            <text x={LABEL_W - 12} y={row.top + GROUP_PAD - 6} textAnchor="end" className="group-count">
              {row.sessions.length}
            </text>
            {row.lanes.map((lane, li) =>
              lane.sessions.map((s) => {
                const y = row.top + GROUP_PAD + li * (LANE_H + LANE_GAP);
                const x0 = layout.x(s.startedAt);
                const w = Math.max(MIN_BAR_PX, layout.x(s.endedAt) - x0);
                const clippedStart = s.startedAt < data.from;
                const rows = [
                  { label: "Project", value: s.projectGroup },
                  { label: "Duration", value: duration(Math.round((s.endedAt - s.startedAt) / 1000)) },
                  { label: "API calls", value: s.apiCalls.toLocaleString() },
                  { label: "Peak context", value: tokens(s.peakContext) },
                  ...(s.agents.length ? [{ label: "Subagents", value: String(s.agents.length) }] : []),
                  ...(showCost && s.costUsd !== null ? [{ label: "Est. cost", value: usd(s.costUsd) }] : []),
                ];
                return (
                  <g key={s.sessionId}>
                    <rect
                      className="mark session-bar"
                      x={x0}
                      y={y}
                      width={w}
                      height={LANE_H - 5}
                      rx={3}
                      fill={`var(${STATUS_VAR[s.live]})`}
                      opacity={clippedStart ? 0.75 : 1}
                      tabIndex={0}
                      onClick={() => setSelected(s.sessionId)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") setSelected(s.sessionId);
                      }}
                      onMouseMove={(e) => show(e, s.title, rows)}
                      onFocus={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        show({ clientX: r.left, clientY: r.top }, s.title, rows);
                      }}
                      onMouseLeave={hide}
                      onBlur={hide}
                    />
                    {/* Subagents ride a thin rail under their parent, at their real times. */}
                    {s.agents.map((a) => {
                      const ax = layout.x(a.startedAt);
                      const aw = Math.max(2, layout.x(a.endedAt) - ax);
                      if (a.endedAt < data.from || a.startedAt > data.to) return null;
                      return (
                        <rect
                          key={a.agentId}
                          className="mark agent-bar"
                          x={ax}
                          y={y + LANE_H - 4}
                          width={aw}
                          height={3}
                          rx={1.5}
                          fill="var(--series-3)"
                          tabIndex={-1}
                          onMouseMove={(e) =>
                            show(e, a.description ?? a.agentType ?? "subagent", [
                              { label: "Type", value: a.agentType ?? "—" },
                              { label: "API calls", value: String(a.apiCalls) },
                              { label: "Duration", value: duration(Math.round((a.endedAt - a.startedAt) / 1000)) },
                            ])
                          }
                          onMouseLeave={hide}
                        />
                      );
                    })}
                  </g>
                );
              }),
            )}
          </g>
        ))}
      </svg>

      {data.sessions.length === 0 && <p className="pad muted">No sessions in this range.</p>}
      {node}
      {selected && <Detail id={selected} showCost={showCost} onClose={() => setSelected(null)} />}
    </div>
  );
}
