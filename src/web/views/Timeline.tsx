import { useEffect, useMemo, useRef, useState } from "react";
import type { LiveStatus, TimelineSession } from "../../shared/types.js";
import { fetchTimeline, useLoad } from "../api.js";
import { useTooltip } from "../charts.js";
import { duration, plural, tokens, usd } from "../format.js";
import { Failed, Page, pickRange, RangePicker, rangeStart, Skeleton, STATUS_LABEL, walk } from "../ui.js";
import { navigate, type UrlState } from "../url.js";

const RANGES = ["6h", "24h", "3d", "7d", "30d"] as const;

const LANE_H = 16;
const LANE_GAP = 3;
const GROUP_PAD = 26;
const LABEL_W = 170;
/** A session shorter than this still gets a visible bar rather than a hairline. */
const MIN_BAR_PX = 3;

const STATUS_VAR: Record<LiveStatus, string> = {
  busy: "--live",
  idle: "--waiting",
  running: "--live",
  recent: "--series-1",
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
  // Count from local midnight, and by the calendar, so clock changes don't shift later ticks.
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  for (; d.getTime() <= to; d.setHours(d.getHours() + step / hour)) {
    const t = d.getTime();
    if (t < from) continue;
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

export default function Timeline({ url, showCost, tick }: { url: UrlState; showCost: boolean; tick: number }): JSX.Element {
  const range = pickRange(RANGES, url.range, url.range === "All" || url.range === "90d" ? "30d" : "24h");
  const { data, error, stale, retry } = useLoad(`${range}|${url.group}`, () => fetchTimeline({ from: rangeStart(range), to: Date.now(), group: url.group }), tick);
  const { show, hide, node } = useTooltip();
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1100);

  // The inspector opening beside the chart changes its width without a window resize.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(600, box.clientWidth)));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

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

  // One Tab stop for all the bars, since there can be hundreds: where the reader last was.
  const [lastBar, setLastBar] = useState("");
  const tabStop = [lastBar, url.session].find((id) => data?.sessions.some((s) => s.sessionId === id)) ?? layout?.rows[0]?.lanes[0]?.sessions[0]?.sessionId;
  const ticks = data ? tickMarks(data.from, data.to) : [];

  return (
    <Page
      title="Timeline"
      note={data ? `${plural(data.sessions.length, "session")}${data.omitted > 0 ? `, ${data.omitted} older ones not drawn` : ""}${showCost ? ". Costs use API list prices, not your bill." : ""}` : "\u00a0"}
      tools={<RangePicker options={RANGES} value={range} />}
    >
      <div ref={boxRef} className={`timeline-box${stale ? " stale" : ""}`}>
      {error && !data && <Failed message={error} retry={retry} />}
      {!error && !data && <Skeleton />}
      {data && layout && data.sessions.length > 0 && (
      <>
      <div className="legend">
        <span><i style={{ background: "var(--series-1)" }} />Session</span>
        <span><i style={{ background: "var(--series-3)", height: 3 }} />Subagent</span>
        <span><i style={{ background: "var(--live)" }} />Working now</span>
        <span><i style={{ background: "var(--waiting)" }} />Waiting for you</span>
      </div>

      <svg
        className="chart timeline"
        viewBox={`0 0 ${width} ${layout.height + 22}`}
        role="group"
        aria-label="Sessions over time, grouped by folder. Arrow keys move between them."
        onKeyDown={(e) => walk(e, ".session-bar", ["ArrowLeft", "ArrowUp"], ["ArrowRight", "ArrowDown"])}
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
                const lasted = duration(Math.round((s.endedAt - s.startedAt) / 1000));
                const rows = [
                  ...(s.live === "ended" ? [] : [{ label: "Status", value: STATUS_LABEL[s.live] }]),
                  { label: "Folder", value: s.projectGroup },
                  { label: "Duration", value: lasted },
                  { label: "API calls", value: s.apiCalls.toLocaleString() },
                  { label: "Peak context", value: tokens(s.peakContext) },
                  ...(s.agents.length ? [{ label: "Subagents", value: String(s.agents.length) }] : []),
                  ...(showCost && s.costUsd !== null ? [{ label: s.agents.length ? "Est. cost with subagents" : "Est. cost", value: usd(s.costUsd) }] : []),
                ];
                return (
                  <g key={s.sessionId}>
                    <rect
                      className={`mark session-bar${url.session === s.sessionId ? " selected" : ""}`}
                      x={x0}
                      y={y}
                      width={w}
                      height={LANE_H - 5}
                      rx={3}
                      fill={`var(${STATUS_VAR[s.live]})`}
                      opacity={clippedStart ? 0.75 : 1}
                      tabIndex={s.sessionId === tabStop ? 0 : -1}
                      role="button"
                      aria-label={[s.title, lasted, s.live === "ended" ? "" : STATUS_LABEL[s.live]].filter(Boolean).join(", ")}
                      aria-current={url.session === s.sessionId || undefined}
                      onClick={() => navigate({ session: s.sessionId })}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter" && e.key !== " ") return;
                        e.preventDefault();
                        navigate({ session: s.sessionId });
                      }}
                      onMouseMove={(e) => show(e, s.title, rows)}
                      onFocus={(e) => {
                        setLastBar(s.sessionId);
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

      </>
      )}
      {data?.sessions.length === 0 && (
        <div className="empty">
          <strong>Nothing ran in this range</strong>
          <p>Try a longer time range.</p>
        </div>
      )}
      </div>
      {node}
    </Page>
  );
}
