import { useMemo, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import type { CauseSplit, Lane, LayerKey, Scale } from "../shared/deep.js";
import { CAUSES } from "../shared/deep.js";
import type { SessionRow } from "../shared/types.js";
import { prefetch, useApp, type Source } from "./data.js";
import { CAUSE, plainSplit, sum, tokens, usd } from "./format.js";
import { go, sessionUrl } from "./route.js";

export const paint = (key: LayerKey): string => `var(--${key})`;
export const Swatch = ({ of }: { of: LayerKey }): JSX.Element => <i className="sw" style={{ background: paint(of) }} />;

/** A sentence that interprets, and the neutral words shown when interpretations are off. */
export function Say({ children, plain }: { children: ReactNode; plain: ReactNode }): JSX.Element {
  return <>{useApp().plain ? plain : children}</>;
}

export function Head({ title, children, aside }: { title: ReactNode; children?: ReactNode; aside?: ReactNode }): JSX.Element {
  return (
    <header className="head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {aside && <div className="facts">{aside}</div>}
    </header>
  );
}

export const Fact = ({ name, children, tip }: { name: string; children: ReactNode; tip?: string }): JSX.Element => (
  <dl className="fact" data-tip={tip}>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </dl>
);

export function SourceButton({ source }: { source: () => Source }): JSX.Element {
  const { openSource } = useApp();
  return (
    <button className="btn src" data-tip="Where the numbers on this page come from, and which are recorded, calculated or estimated." onClick={() => openSource(source())}>
      <i aria-hidden="true">{"{ }"}</i>Source
    </button>
  );
}

export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, ReactNode][]; onChange: (v: T) => void }): JSX.Element {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([v, name]) => (
        <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{name}</button>
      ))}
    </div>
  );
}

export function Toggle({ on, onChange, children }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode }): JSX.Element {
  return (
    <button className="toggle" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <i aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

/** One amount divided by cause, always in the same order and shades. */
export function CauseStrip({ cost: whole, of = sum(whole) }: { cost: CauseSplit; of?: number }): JSX.Element {
  const { plain } = useApp();
  const cost = plain ? plainSplit(whole) : whole;
  return (
    <span className="strip" role="img" aria-label={CAUSES.filter((k) => !plain || k !== "redo").map((k, i) => `${CAUSE[k].name} ${usd(cost[i])}`).join(", ")} style={{ width: `${of ? (sum(cost) / of) * 100 : 0}%` }}>
      {CAUSES.map((k, i) => (cost[i]! > 0 ? <i key={k} className={`c-${k}`} style={{ flexGrow: cost[i]! / sum(cost) }} data-tip={`${CAUSE[k].name} ${usd(cost[i])}`} /> : null))}
    </span>
  );
}

export function Problem({ text, retry }: { text: string; retry?: () => void }): JSX.Element {
  return (
    <div className="problem" role="alert">
      <p>{text}</p>
      {retry && <button className="btn" onClick={retry}>Try again</button>}
    </div>
  );
}
export const Loading = ({ what }: { what: string }): JSX.Element => <p className="loading" role="status">{`Loading ${what}…`}</p>;
export const Empty = ({ children }: { children: ReactNode }): JSX.Element => <p className="empty">{children}</p>;

/** Link props that open a page without a reload, and still work for "open in a new tab". */
export function linkTo(url: string, before?: (e: MouseEvent<HTMLAnchorElement>) => void): { href: string; onClick: (e: MouseEvent<HTMLAnchorElement>) => void } {
  return {
    href: url,
    onClick: (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      before?.(e);
      go(url);
    },
  };
}

/** Link to a session. Its name and drawing travel to the page that opens. */
export function sessionLink(id: string, params: Parameters<typeof sessionUrl>[1] = {}): ReturnType<typeof linkTo> & { onPointerEnter: () => void; onFocus: () => void } {
  const warm = (): void => {
    prefetch(replayPath(id, params.agent ? String(params.agent) : null));
    prefetch(`sessions/${id}`);
  };
  return {
    ...linkTo(sessionUrl(id, params), (e) => {
      const row = e.currentTarget;
      row.querySelector<HTMLElement>("[data-morph=title]")?.style.setProperty("view-transition-name", "title");
      row.querySelector<HTMLElement>("[data-morph=land]")?.style.setProperty("view-transition-name", "land");
    }),
    onPointerEnter: warm,
    onFocus: warm,
  };
}
export const replayPath = (id: string, agent: string | null): string => `next/replay/${id}${agent ? `?agent=${encodeURIComponent(agent)}` : ""}`;

/** How much taller than normal a drawing is. Ordinary sessions all come out at 1. */
export const tallness = (peak: number, full: number): number => (peak > full * 1.01 ? peak / full : 1);
export const scaleText = ({ full, from }: Scale): string => (from === "largest" ? `the largest context, ${tokens(full)} tokens` : `${tokens(full)} tokens, where sessions are ${from === "setting" ? "set to be" : "usually"} compacted`);
/** The same in a few words, for a line in a drawing. */
export const scaleLine = ({ full, from }: Scale): string => `${from === "largest" ? "Largest context" : from === "setting" ? "Set to compact at" : "Usually compacted at"} ${tokens(full)}`;

const W = 600;
const H = 46;
type Point = readonly [x0: number, x1: number, context: number, results: number, own: number];
const BANDS = [
  { fill: "var(--tools)", top: (p: Point) => p[2] - p[3] - p[4] },
  { fill: "var(--claude)", top: (p: Point) => p[2] - p[3] },
  { fill: "var(--res)", top: (p: Point) => p[2] },
];
/** Three bands drawn from the back: everything, then without results, then setup alone. */
function Bands({ points, full, tall }: { points: Point[]; full: number; tall: number }): JSX.Element {
  const max = full * tall;
  const paths = useMemo(() => BANDS.map((b) => points.map((p) => `M${p[0].toFixed(1)} ${H}V${(H - (Math.max(0, b.top(p)) / max) * H).toFixed(1)}H${p[1].toFixed(1)}V${H}z`).join("")).reverse(), [points, max]);
  return (
    <svg className="shape" data-morph="land" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" style={{ "--tall": tall } as CSSProperties}>
      <path className="ground" d={`M0 ${H}H${W}`} />
      {paths.map((d, i) => <path key={i} d={d} fill={BANDS[2 - i]!.fill} />)}
      {tall > 1 && <path className="normal" d={`M0 ${H - H / tall}H${W}`} />}
    </svg>
  );
}

/** A session from its first call to its last. */
export function Shape({ points, full, tall }: { points: [number, number, number][] | undefined; full: number; tall: number }): JSX.Element {
  const drawn = useMemo(() => {
    const step = Math.min(W / Math.max(1, points?.length ?? 1), 24);
    return (points ?? []).map(([c, r, o], i): Point => [i * step, (i + 1) * step + 0.4, c, r, o]);
  }, [points]);
  return <Bands points={drawn} full={full} tall={tall} />;
}

/** A session on a clock. A gap in the drawing is time without calls. */
export function LaneShape({ lane, from, to, full }: { lane: Lane; from: number; to: number; full: number }): JSX.Element {
  const points = useMemo(() => {
    const x = (t: number): number => ((t - from) / (to - from)) * W;
    const holds = 4 * 60_000;
    return lane.points.map(([ts, c, r, o], i): Point => {
      const next = lane.points[i + 1]?.[0] ?? ts;
      return [x(ts), Math.max(x(ts) + 1.6, x(Math.min(next, ts + holds)) + 0.3), c, r, o];
    });
  }, [lane, from, to]);
  return <Bands points={points} full={full} tall={tallness(Math.max(0, ...points.map((p) => p[2])), full)} />;
}

export const STATE: Record<SessionRow["live"], { name: string; className: string; what: string }> = {
  busy: { name: "Working", className: "working", what: "Claude is busy, or waits for you to allow something. Claude Code does not record which." },
  idle: { name: "Your turn", className: "waiting", what: "Claude has finished and the session is open." },
  running: { name: "Open", className: "open", what: "A program runs this session, for example through the Agent SDK." },
  recent: { name: "Active recently", className: "open", what: "Something was written in the last five minutes, but Claude Code does not list the session as open." },
  ended: { name: "Closed", className: "", what: "No longer open. It can still be resumed." },
};
export function State({ of, children }: { of: SessionRow; children?: ReactNode }): JSX.Element {
  return (
    <span className="state">
      <i className={`dot ${STATE[of.live].className}`} aria-hidden="true" />
      <span>{STATE[of.live].name}{children}</span>
    </span>
  );
}

export const pct = (n: number): CSSProperties => ({ width: `${Math.max(0, Math.min(1, n)) * 100}%` });
