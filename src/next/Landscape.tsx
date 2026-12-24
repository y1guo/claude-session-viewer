import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { DeepCall, DeepEvent, DeepTool, Scale } from "../shared/deep.js";
import { clock, LAYER, REBUILD, span, tokens } from "./format.js";
import { calm } from "./route.js";
import { useApp } from "./data.js";
import { scaleLine } from "./ui.js";

const H = 340;
const AXIS = 26;

interface Mark { at: number; text: string; kind: "compact" | "redo" }

/** The width of an element, kept up to date. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const seen = new ResizeObserver(() => setWidth(el.clientWidth));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [ref, width];
}

/** Each layer as one shape in call units, so that zooming only changes a transform. */
function layerPaths(calls: DeepCall[], top: number): string[] {
  const y = (v: number): string => (H - (v / top) * H).toFixed(1);
  const below = calls.map(() => 0);
  return LAYER.map((_, k) => {
    let up = "";
    let back = "";
    calls.forEach((c, i) => {
      const from = below[i]!;
      const to = from + (c.layers[k] ?? 0);
      up += `${i ? "L" : "M"}${i} ${y(to)}H${i + 1}`;
      back = `L${i + 1} ${y(from)}H${i}${back}`;
      below[i] = to;
    });
    return `${up}${back}z`;
  });
}

export function Landscape({ calls, tools, events, at, onAt, layer, limit, scale, top }: { calls: DeepCall[]; tools: DeepTool[]; events: DeepEvent[]; at: number; onAt: (at: number) => void; layer: number | null; limit: number; scale: Scale; /** The context that reaches the upper edge. */ top: number }): JSX.Element {
  const { plain } = useApp();
  const id = useId();
  const n = calls.length;
  const [box, width] = useWidth<HTMLDivElement>();
  const [win, setWin] = useState<[number, number]>([0, n]);
  const [hover, setHover] = useState<number | null>(null);
  const dragging = useRef(false);
  const target = useRef(win);
  const frame = useRef(0);

  const paths = useMemo(() => layerPaths(calls, top), [calls, top]);
  const marks = useMemo((): Mark[] => calls.flatMap((c, i): Mark[] => {
    if (c.cause === "compact") return [{ at: i, text: "Compacted", kind: "compact" }];
    if (plain || !c.cause || c.redo < 5_000) return [];
    return [{ at: i, text: c.cause === "hour" || c.cause === "pause" ? `${span(c.gap)} pause` : REBUILD[c.cause], kind: "redo" }];
  }), [calls, plain]);
  const prompts = useMemo(() => events.filter((e) => e.kind === "prompt" && e.seq < n), [events, n]);
  const firstTool = useMemo(() => new Map([...tools].reverse().map((t) => [t.seq, t])), [tools]);

  const [a, b] = win;
  const x = useCallback((i: number) => ((i - a) / (b - a)) * width, [a, b, width]);
  const callAt = (clientX: number): number => {
    const r = box.current!.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor(a + ((clientX - r.left) / r.width) * (b - a))));
  };

  const move = useCallback((from: number, size: number) => {
    const w = Math.max(Math.min(12, n), Math.min(n, size));
    const start = Math.max(0, Math.min(n - w, from));
    target.current = [start, start + w];
    cancelAnimationFrame(frame.current);
    const step = (): void => {
      setWin(([p, q]) => {
        const [tp, tq] = target.current;
        const near = calm.matches || Math.abs(tp - p) + Math.abs(tq - q) < 0.02 * (tq - tp);
        if (!near) frame.current = requestAnimationFrame(step);
        return near ? target.current : [p + (tp - p) * 0.24, q + (tq - q) * 0.24];
      });
    };
    frame.current = requestAnimationFrame(step);
  }, [n]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  // A refresh can add calls to the session on screen.
  const had = useRef(n);
  useEffect(() => {
    // Someone who has zoomed in stays where they are.
    if (target.current[0] <= 0 && target.current[1] >= had.current) move(0, n);
    had.current = n;
  }, [n, move]);
  // Follow the chosen call when it leaves the part on screen.
  useEffect(() => {
    const [p, q] = target.current;
    if (at < p || at >= q) move(at < p ? at - (q - p) * 0.15 : at - (q - p) * 0.85, q - p);
    // Only when another call is chosen: a refresh must not pull the view back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  const zoom = useCallback((factor: number, around: number) => {
    const [p, q] = target.current;
    const size = Math.max(Math.min(12, n), Math.min(n, (q - p) * factor));
    move(around - ((around - p) / (q - p)) * size, size);
  }, [move, n]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      const [p, q] = target.current;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        zoom(Math.exp(Math.max(-40, Math.min(40, e.deltaY)) * 0.012), p + ((e.clientX - r.left) / r.width) * (q - p));
      } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && q - p < n) {
        e.preventDefault();
        move(p + (e.deltaX / el.clientWidth) * (q - p), q - p);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoom, move, n, box]);

  /** Compactions closer than a label apart would hatch the drawing, so they shrink to a notch. */
  const dense = marks.filter((m) => m.kind === "compact" && m.at >= a && m.at < b).length > width / 84;

  // Labels only where there is room, the most telling first.
  const labels = useMemo(() => {
    const taken: [number, number][] = [];
    const shown = new Map<number, "start" | "end">();
    for (const m of [...marks].filter((m) => !dense || m.kind === "redo").sort((p, q) => (p.kind === q.kind ? p.at - q.at : p.kind === "redo" ? -1 : 1))) {
      const px = x(m.at);
      if (px < 0 || px > width) continue;
      const w = m.text.length * 7 + 14;
      const side = px + w > width ? "end" : "start";
      const range: [number, number] = side === "end" ? [px - w, px] : [px, px + w];
      if (range[0] < 0 || taken.some(([p, q]) => range[0] < q && range[1] > p)) continue;
      taken.push(range);
      shown.set(m.at, side);
    }
    return shown;
  }, [marks, dense, x, width]);

  const ticks = useMemo(() => {
    const raw = (b - a) / Math.max(2, width / 130);
    const base = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
    const step = Math.max(1, [1, 2, 5, 10].map((k) => k * base).find((k) => k >= raw) ?? 1);
    const out: number[] = [];
    for (let i = Math.ceil(a / step) * step; i < b; i += step) out.push(Math.round(i));
    return out;
  }, [a, b, width]);

  const cursor = x(at + 0.5);
  const stretch = `matrix(${width / (b - a)} 0 0 1 ${(-a * width) / (b - a)} 0)`;
  const layers = paths.map((d, k) => <path key={k} d={d} fill={`var(--${LAYER[k]!.key})`} className={layer === null || layer === k ? "" : "dim"} />);
  const hot = hover !== null && hover !== at ? calls[hover] : undefined;

  return (
    <div className="landwrap">
      <div
        className="land" ref={box}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          onAt(callAt(e.clientX));
        }}
        onPointerMove={(e) => {
          if (dragging.current) onAt(callAt(e.clientX));
          else if (e.pointerType === "mouse") setHover(callAt(e.clientX));
        }}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
        onPointerLeave={() => setHover(null)}
      >
        <svg width={width} height={H + AXIS} aria-hidden="true">
          <defs>
            <clipPath id={`${id}p`}><rect x="0" y="-20" width={Math.max(0, x(at + 1))} height={H + 20} /></clipPath>
            <clipPath id={`${id}f`}><rect x={x(at + 1)} y="-20" width={Math.max(0, width - x(at + 1))} height={H + 20} /></clipPath>
          </defs>
          <g className="rise">
            <g clipPath={`url(#${id}f)`} className="later"><g transform={stretch}>{layers}</g></g>
            <g clipPath={`url(#${id}p)`}><g transform={stretch}>{layers}</g></g>
          </g>
          {marks.map((m) => {
            const px = x(m.at);
            if (px < 0 || px > width) return null;
            const notch = dense && m.kind === "compact";
            const side = notch ? undefined : labels.get(m.at);
            return (
              <g key={m.at} className={`mark ${m.kind} ${notch ? "notch" : ""}`}>
                <line x1={px} x2={px} y1={notch ? H + 1 : side ? 0 : 20} y2={notch ? H + 6 : H} />
                {side && <text x={px + (side === "end" ? -7 : 7)} y={13} textAnchor={side}>{m.text}</text>}
              </g>
            );
          })}
          {[{ at: scale.full, text: scaleLine(scale) }, ...(limit < top ? [{ at: limit, text: `Limit ${tokens(limit)}` }] : [])].map(({ at, text }) => {
            const y = H - (at / top) * H;
            return <g key={text} className="limit"><line x1="0" x2={width} y1={y} y2={y} /><text x={width} y={y - 7} textAnchor="end">{text}</text></g>;
          })}
          <line className="floor" x1="0" x2={width} y1={H} y2={H} />
          {ticks.map((i) => <text key={i} x={x(i + 0.5)} y={H + 19} textAnchor={x(i) < 20 ? "start" : x(i) > width - 24 ? "end" : "middle"}>{i === ticks[0] ? `Call ${i + 1}` : i + 1}</text>)}
          {hot && <line className="ghost" x1={x(hover! + 0.5)} x2={x(hover! + 0.5)} y1="0" y2={H} />}
          <g className="cursor" transform={`translate(${cursor} 0)`}><line y1="0" y2={H} /><circle r="5" cy="0" /></g>
        </svg>
        {hot && (
          <div className="tip" style={{ left: Math.max(4, Math.min(width - 250, x(hover! + 0.5) + 12)) }}>
            <b>{`Call ${hover! + 1}, ${clock(hot.ts)}, ${tokens(hot.context)}`}</b>
            {hot.cause === "compact" && <span>Compacted just before</span>}
            <span>{hot.say ?? firstTool.get(hover!)?.label ?? firstTool.get(hover!)?.name ?? "Thinking"}</span>
          </div>
        )}
      </div>
      {prompts.length > 0 && (
        <div className="prompts" role="group" aria-label="Your messages">
          {prompts.map((e) => {
            const px = x(e.seq);
            return px < -2 || px > width ? null : <button key={e.line} style={{ left: px }} aria-label={`Message at call ${e.seq + 1}: ${e.label.slice(0, 80)}`} data-tip={e.label} onClick={() => onAt(e.seq)} />;
          })}
        </div>
      )}
      <input className="scrub" style={{ "--at": `${n > 1 ? (at / (n - 1)) * 100 : 0}%` } as CSSProperties} type="range" min={0} max={Math.max(0, n - 1)} value={at} onChange={(e) => onAt(Number(e.target.value))} aria-label="Call" aria-valuetext={`Call ${at + 1} of ${n}`} />
      <div className="zoom">
        <button className="btn" aria-label="Zoom out" data-tip="Show more calls" disabled={b - a >= n} onClick={() => zoom(2.2, at)}>−</button>
        <button className="btn" aria-label="Zoom in" data-tip="Show fewer calls, larger" disabled={b - a <= Math.min(12, n)} onClick={() => zoom(1 / 2.2, at)}>+</button>
        {b - a < n - 0.5 && <button className="btn" onClick={() => move(0, n)}>Show all</button>}
      </div>
    </div>
  );
}
