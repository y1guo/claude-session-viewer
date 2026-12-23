import type { SessionMetrics } from "../shared/deep.js";
import type { SessionRow } from "../shared/types.js";
import { duration } from "../web/format.js";
import { useApp, type Figure } from "./data.js";
import { exact, plural, tokens, usd } from "./format.js";

export type Metric = "cost" | "rebuilt" | "compactions" | "active";
interface Cell { main: string; small: string; title?: string }
interface Column {
  key: Metric;
  name: string;
  value: (s: SessionRow, m: SessionMetrics | undefined) => number;
  cell: (s: SessionRow, m: SessionMetrics | undefined) => Cell;
}

/** "12%", and never "0%" for something or "100%" for nearly everything. */
function part(n: number, of: number): string {
  const p = of ? (n / of) * 100 : 0;
  return p > 0 && p < 1 ? "<1%" : p > 99 && p < 100 ? ">99%" : `${Math.round(p)}%`;
}
const byAgents = (s: SessionRow): number => Math.max(0, (s.rollup.costUsd ?? 0) - (s.costUsd ?? 0));

const COST: Column = {
  key: "cost", name: "Cost",
  value: (s) => s.rollup.costUsd ?? 0,
  cell: (s) => ({
    main: usd(s.rollup.costUsd),
    small: byAgents(s) ? `${part(byAgents(s), s.rollup.costUsd!)} agents` : "",
    title: `At API list prices${s.rollup.agentCount ? `. ${plural(s.rollup.agentCount, "agent")} cost ${usd(byAgents(s))} of it` : ""}`,
  }),
};
const rebuilt = (showCost: boolean): Column => ({
  key: "rebuilt", name: "Rebuilding",
  value: (_, m) => (showCost ? m?.lost : m?.again) ?? 0,
  cell: (s, m) => {
    if (!m) return { main: "", small: "" };
    const title = `${exact(m.again)} tokens sent again because the cache had lost them. ${part(m.read, m.sent)} of all tokens came from the cache`;
    if (!m.again) return { main: "None", small: "", title };
    return m.lost === null ? { main: tokens(m.again), small: "sent again", title } : { main: usd(m.lost), small: s.rollup.costUsd ? `${part(m.lost, s.rollup.costUsd)} of cost` : "", title };
  },
});
/** Stands in for rebuilding, which is an interpretation. */
const CACHED: Column = {
  key: "rebuilt", name: "From cache",
  value: (_, m) => (m?.sent ? m.read / m.sent : 0),
  cell: (_, m) => (m ? { main: part(m.read, m.sent), small: "", title: `${exact(m.read)} of ${exact(m.sent)} tokens` } : { main: "", small: "" }),
};
const COMPACTED: Column = {
  key: "compactions", name: "Compactions",
  value: (_, m) => m?.compactions ?? 0,
  cell: (s, m) => ({
    main: m ? (m.compactions ? exact(m.compactions) : "None") : "",
    small: `peak ${tokens(s.peakContext)}`,
    title: `${m && m.compactions > 1 && s.activeSeconds >= 60 ? `One every ${duration(s.activeSeconds / m.compactions)} of active time. ` : ""}The largest context was ${exact(s.peakContext)} tokens. Agents are not included`,
  }),
};
const ACTIVE: Column = {
  key: "active", name: "Active time",
  value: (s) => s.activeSeconds,
  cell: (s) => {
    const whole = ((s.lastActivityAt ?? 0) - (s.startedAt ?? 0)) / 1000;
    // Rounded to a second, the active part can come out longer than the whole.
    return { main: duration(s.activeSeconds), small: whole >= 60 ? `of ${long(whole)}` : "", title: "Time with something going on, of the time from the first message to the last" };
  },
};
/** As short as the active time above it. */
const long = (seconds: number): string => (seconds < 100 * 3600 ? duration(seconds) : `${Math.round(seconds / 86_400)} days`);

export function useColumns(): Column[] {
  const { plain, showCost } = useApp();
  return [...(showCost ? [COST] : []), plain ? CACHED : rebuilt(showCost), COMPACTED, ACTIVE];
}

/** The names of the columns, which also sort the list where it can be sorted. */
export function MetricHeads({ sort, onSort }: { sort?: string; onSort?: (m: Metric) => void }): JSX.Element {
  return (
    <>
      {useColumns().map((c) => (
        <span key={c.key} className="r metric">
          {onSort ? <button aria-pressed={sort === c.key} title={`Highest ${c.name.toLowerCase()} first`} onClick={() => onSort(c.key)}>{c.name}</button> : c.name}
        </span>
      ))}
    </>
  );
}

export function Metrics({ of: s, more }: { of: SessionRow; more: SessionMetrics | undefined }): JSX.Element {
  return (
    <>
      {useColumns().map((c) => {
        const { main, small, title } = c.cell(s, more);
        return (
          <span key={c.key} className="r metric num" title={title}>
            <span className="vh">{`${c.name} `}</span>
            {main === "None" ? <span className="mute">None</span> : main}
            <small>{small}</small>
          </span>
        );
      })}
    </>
  );
}

export const metricFigures = (showCost: boolean, plain: boolean): Figure[] => [
  ...(showCost ? [{ tag: "Calculated" as const, name: "Cost", how: "Every token at the API list price, agents included, and the part of it that the agents cost. A subscription is not billed this way." }] : []),
  plain ? { tag: "Calculated", name: "From cache", how: "The tokens read from the cache, of all tokens sent, agents included." }
    : { tag: "Interpretation", name: "Rebuilding", how: "What was paid again for text that the cache had held and lost, mostly because a session went on after a pause. Agents are included." },
  { tag: "Recorded", name: "Compactions", how: "How many times a summary replaced the conversation because the context was full, or on request. Each one is paid for: the summary is written, and what was lost is often read again. Below it is the largest context of any call. Auto-compaction keeps that near one limit in long sessions, so one far above the others went without it. Agents are not included in either." },
  { tag: "Calculated", name: "Active time", how: "The gaps between messages, leaving out every gap longer than the configured limit, which is five minutes unless you changed it. Below it is the time from the first message to the last, pauses included." },
];
