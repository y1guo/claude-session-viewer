import { Fragment, useState, type ReactNode } from "react";

/**
 * Hand-rolled SVG chart primitives.
 *
 * Conventions applied throughout (see the dataviz method):
 *  - bars capped at 24px with a 2px surface gap between touching marks;
 *  - rounded data-end, square at the baseline;
 *  - hairline solid gridlines, never dashed;
 *  - text wears text tokens, never a series colour;
 *  - every mark is its own hover/focus target with a tooltip, and every value a
 *    tooltip shows is also reachable from the table view.
 */

export const SERIES_VARS = ["--series-1", "--series-2", "--series-3", "--series-4"] as const;
const SEQ_STEPS = ["--seq-0", "--seq-1", "--seq-2", "--seq-3", "--seq-4", "--seq-5", "--seq-6"] as const;

export interface TooltipRow {
  label: string;
  value: string;
  colorVar?: string;
}

interface TipState {
  x: number;
  y: number;
  title: string;
  rows: TooltipRow[];
}

/** Shared tooltip surface; `useTooltip` wires the handlers onto any mark. */
export function useTooltip(): {
  tip: TipState | null;
  show: (e: { clientX: number; clientY: number }, title: string, rows: TooltipRow[]) => void;
  hide: () => void;
  node: ReactNode;
} {
  const [tip, setTip] = useState<TipState | null>(null);
  const show = (e: { clientX: number; clientY: number }, title: string, rows: TooltipRow[]): void =>
    setTip({ x: e.clientX, y: e.clientY, title, rows });
  const hide = (): void => setTip(null);
  const node = tip ? (
    <div className="tooltip" style={{ left: Math.min(tip.x + 14, window.innerWidth - 200), top: tip.y + 14 }} role="status">
      <div className="tooltip-title">{tip.title}</div>
      {tip.rows.map((r, i) => (
        // Labels can repeat (two errors in the same minute), so key on position.
        <div className="tooltip-row" key={i}>
          <span className="tooltip-key">
            {r.colorVar && <span className="tooltip-line" style={{ background: `var(${r.colorVar})` }} />}
            {r.label}
          </span>
          <span className="tooltip-value">{r.value}</span>
        </div>
      ))}
    </div>
  ) : null;
  return { tip, show, hide, node };
}

export interface StackSeries {
  key: string;
  label: string;
  colorVar: string;
  values: number[];
}

/** Stacked columns over a time axis. One y-scale only — never a second axis. */
export function StackedColumns({
  labels,
  series,
  format,
  height = 220,
}: {
  labels: string[];
  series: StackSeries[];
  format: (n: number) => string;
  height?: number;
}): JSX.Element {
  const { show, hide, node } = useTooltip();
  if (labels.length === 0) return <p className="muted pad">No data in this range.</p>;

  const width = 900;
  const padLeft = 52;
  const padBottom = 24;
  const padTop = 8;
  const plotW = width - padLeft - 8;
  const plotH = height - padBottom - padTop;

  const totals = labels.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const max = Math.max(1, ...totals);
  const band = plotW / labels.length;
  const barW = Math.min(24, Math.max(3, band - 6));

  // Round the axis to clean numbers; the ticks carry what isn't directly labelled.
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);

  return (
    <>
      <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Tokens over time">
        {ticks.map((t) => {
          const y = padTop + plotH - (t / max) * plotH;
          return (
            <g key={t}>
              <line className="grid-line" x1={padLeft} x2={width - 8} y1={y} y2={y} />
              <text x={padLeft - 8} y={y + 3} textAnchor="end">
                {format(t)}
              </text>
            </g>
          );
        })}
        {labels.map((label, i) => {
          const x = padLeft + i * band + (band - barW) / 2;
          let cursor = padTop + plotH;
          const rows: TooltipRow[] = series
            .map((s) => ({ label: s.label, value: format(s.values[i] ?? 0), colorVar: s.colorVar }))
            .filter((r) => r.value !== format(0));
          return (
            <g key={label}>
              {series.map((s, si) => {
                const v = s.values[i] ?? 0;
                if (v <= 0) return null;
                const h = (v / max) * plotH;
                // 2px surface gap separates touching segments; the top segment keeps
                // the rounded data-end, the rest stay square against the baseline.
                const drawn = Math.max(1, h - 2);
                cursor -= h;
                const isTop = series.slice(si + 1).every((rest) => (rest.values[i] ?? 0) <= 0);
                return (
                  <rect
                    key={s.key}
                    className="mark"
                    x={x}
                    y={cursor}
                    width={barW}
                    height={drawn}
                    rx={isTop ? 4 : 0}
                    fill={`var(${s.colorVar})`}
                    tabIndex={0}
                    onMouseMove={(e) => show(e, label, rows)}
                    onFocus={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      show({ clientX: r.left, clientY: r.top }, label, rows);
                    }}
                    onMouseLeave={hide}
                    onBlur={hide}
                  />
                );
              })}
            </g>
          );
        })}
        {labels.map((label, i) => {
          // Label sparingly: first, last, and the tallest column.
          const isEdge = i === 0 || i === labels.length - 1 || totals[i] === max;
          if (!isEdge || labels.length > 40) return null;
          return (
            <text key={label} x={padLeft + i * band + band / 2} y={height - 8} textAnchor="middle">
              {label.slice(-5)}
            </text>
          );
        })}
      </svg>
      {node}
    </>
  );
}

/** Horizontal bars for a single measure across nominal categories: one hue for all. */
export function BarList({
  rows,
  format,
  max,
}: {
  rows: { name: string; value: number; detail?: string }[];
  format: (n: number) => string;
  max?: number;
}): JSX.Element {
  if (rows.length === 0) return <p className="muted pad">Nothing in this range.</p>;
  const top = max ?? Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="bar-list">
      {rows.map((r) => (
        <div className="bar-row" key={r.name}>
          <span className="bar-name" title={r.name}>
            {r.name}
          </span>
          <span className="bar-track">
            <span className="bar-fill" style={{ width: `${Math.max(1, (r.value / top) * 100)}%` }} />
          </span>
          <span className="bar-value">{r.detail ?? format(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Day x hour magnitude — one hue, light to dark, with a scale legend. */
export function Heatmap({ cells }: { cells: { day: number; hour: number; apiCalls: number }[] }): JSX.Element {
  const { show, hide, node } = useTooltip();
  const grid = new Map<string, number>();
  let max = 0;
  for (const c of cells) {
    grid.set(`${c.day}-${c.hour}`, c.apiCalls);
    if (c.apiCalls > max) max = c.apiCalls;
  }
  if (max === 0) return <p className="muted pad">No activity in this range.</p>;

  const stepFor = (v: number): string => {
    if (v <= 0) return SEQ_STEPS[0];
    const idx = Math.min(SEQ_STEPS.length - 1, 1 + Math.floor((v / max) * (SEQ_STEPS.length - 2)));
    return SEQ_STEPS[idx]!;
  };

  return (
    <>
      <div className="heat">
        {DAYS.map((day, d) => (
          <Fragment key={day}>
            <span className="heat-axis">
              {day}
            </span>
            {Array.from({ length: 24 }, (_, h) => {
              const v = grid.get(`${d}-${h}`) ?? 0;
              return (
                <div
                  key={`${d}-${h}`}
                  className="heat-cell mark"
                  style={{ background: `var(${stepFor(v)})` }}
                  tabIndex={v > 0 ? 0 : -1}
                  onMouseMove={(e) => show(e, `${day} ${String(h).padStart(2, "0")}:00`, [{ label: "API calls", value: v.toLocaleString() }])}
                  onFocus={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    show({ clientX: r.left, clientY: r.top }, `${day} ${String(h).padStart(2, "0")}:00`, [
                      { label: "API calls", value: v.toLocaleString() },
                    ]);
                  }}
                  onMouseLeave={hide}
                  onBlur={hide}
                />
              );
            })}
          </Fragment>
        ))}
      </div>
      <div className="heat-hours">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h}>{h % 6 === 0 ? h : ""}</span>
        ))}
      </div>
      <div className="scale" style={{ marginTop: 8 }}>
        <span>0</span>
        {SEQ_STEPS.map((v) => (
          <span key={v} className="scale-step" style={{ background: `var(${v})` }} />
        ))}
        <span>{max.toLocaleString()} calls</span>
      </div>
      {node}
    </>
  );
}

/** Distribution of a continuous measure, with percentile markers. */
export function Histogram({
  bins,
  markers,
  formatX,
}: {
  bins: { start: number; end: number; sessions: number }[];
  markers: { label: string; value: number }[];
  formatX: (n: number) => string;
}): JSX.Element {
  const { show, hide, node } = useTooltip();
  if (bins.length === 0) return <p className="muted pad">No sessions in this range.</p>;

  const width = 900;
  const height = 190;
  const padLeft = 40;
  const padBottom = 26;
  const plotW = width - padLeft - 8;
  const plotH = height - padBottom - 10;
  const max = Math.max(...bins.map((b) => b.sessions), 1);
  const band = plotW / bins.length;
  const barW = Math.min(24, Math.max(3, band - 4));
  const domainMax = bins[bins.length - 1]!.end;

  return (
    <>
      <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Distribution of peak context per session">
        <line className="grid-line" x1={padLeft} x2={width - 8} y1={10 + plotH} y2={10 + plotH} />
        {bins.map((b, i) => {
          const h = (b.sessions / max) * plotH;
          const x = padLeft + i * band + (band - barW) / 2;
          return (
            <rect
              key={b.start}
              className="mark"
              x={x}
              y={10 + plotH - h}
              width={barW}
              height={Math.max(1, h)}
              rx={4}
              fill="var(--series-1)"
              tabIndex={0}
              onMouseMove={(e) =>
                show(e, `${formatX(b.start)}–${formatX(b.end)}`, [{ label: "Sessions", value: String(b.sessions) }])
              }
              onFocus={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                show({ clientX: r.left, clientY: r.top }, `${formatX(b.start)}–${formatX(b.end)}`, [
                  { label: "Sessions", value: String(b.sessions) },
                ]);
              }}
              onMouseLeave={hide}
              onBlur={hide}
            />
          );
        })}
        {markers.map((m) => {
          const x = padLeft + (m.value / domainMax) * plotW;
          if (!Number.isFinite(x)) return null;
          return (
            <g key={m.label}>
              <line className="grid-line" x1={x} x2={x} y1={10} y2={10 + plotH} />
              <text x={x + 3} y={18}>
                {m.label} {formatX(m.value)}
              </text>
            </g>
          );
        })}
        <text x={padLeft} y={height - 8}>
          0
        </text>
        <text x={width - 8} y={height - 8} textAnchor="end">
          {formatX(domainMax)}
        </text>
      </svg>
      {node}
    </>
  );
}
