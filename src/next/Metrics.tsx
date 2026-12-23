import type { SessionMetrics } from "../shared/deep.js";
import type { SessionRow } from "../shared/types.js";
import { duration } from "../web/format.js";
import { useApp, type Figure } from "./data.js";
import { TERMS } from "./glossary.js";
import { exact, plural, tokens, usd } from "./format.js";

export type Metric = "cost" | "rebuilt" | "compactions" | "active";
interface Cell { main: string; small: string; title?: string }
interface Column {
  key: Metric;
  term: (typeof TERMS)[keyof typeof TERMS];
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
  key: "cost", term: TERMS.cost,
  value: (s) => s.rollup.costUsd ?? 0,
  cell: (s) => ({
    main: usd(s.rollup.costUsd),
    small: byAgents(s) ? `${usd(s.costUsd)} itself` : "",
    title: `At API list prices${s.rollup.agentCount ? `. ${plural(s.rollup.agentCount, "agent")} cost ${usd(byAgents(s))} of it, or ${part(byAgents(s), s.rollup.costUsd ?? 0)}` : ""}`,
  }),
};
const rebuilt = (showCost: boolean): Column => ({
  key: "rebuilt", term: TERMS.rebuilt,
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
  key: "rebuilt", term: TERMS.cached,
  value: (_, m) => (m?.sent ? m.read / m.sent : 0),
  cell: (_, m) => (m ? { main: part(m.read, m.sent), small: "", title: `${exact(m.read)} of ${exact(m.sent)} tokens` } : { main: "", small: "" }),
};
const COMPACTED: Column = {
  key: "compactions", term: TERMS.compactions,
  value: (_, m) => m?.compactions ?? 0,
  cell: (s, m) => ({
    main: m ? (m.compactions ? exact(m.compactions) : "None") : "",
    small: `peak ${tokens(s.peakContext)}`,
    title: `${m && m.compactions > 1 && s.activeSeconds >= 60 ? `One every ${duration(s.activeSeconds / m.compactions)} of active time. ` : ""}The largest context was ${exact(s.peakContext)} tokens. Agents are not included`,
  }),
};
const ACTIVE: Column = {
  key: "active", term: TERMS.active,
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
        <span key={c.key} className="r metric" data-tip={onSort ? undefined : `${c.term.name}\n${c.term.tip}`}>
          {onSort ? <button aria-pressed={sort === c.key} data-tip={`${c.term.name}\n${c.term.tip} Press to put the highest first.`} onClick={() => onSort(c.key)}>{c.term.name}</button> : c.term.name}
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
          <span key={c.key} className="r metric num" data-tip={title}>
            <span className="vh">{`${c.term.name} `}</span>
            {main === "None" ? <span className="mute">None</span> : main}
            <small>{small}</small>
          </span>
        );
      })}
    </>
  );
}

export const metricFigures = (showCost: boolean, plain: boolean): Figure[] => [...(showCost ? [TERMS.cost] : []), plain ? TERMS.cached : TERMS.rebuilt, TERMS.compactions, TERMS.active];
