import { useMemo } from "react";
import type { Lane, LanesResponse, MetricsResponse } from "../../shared/deep.js";
import type { SessionRow } from "../../shared/types.js";
import { useApi, useApp, type Source } from "../data.js";
import { TERMS } from "../glossary.js";
import { clock, relative, toolName, usd } from "../format.js";
import { metricFigures, MetricHeads, Metrics } from "../Metrics.js";
import { setParams, useRoute } from "../route.js";
import { Empty, Fact, Head, LaneShape, Loading, Problem, Say, scaleText, Segments, sessionLink, SourceButton, State } from "../ui.js";

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const count = (n: number): string => WORDS[n] ?? String(n);
const HOURS = ["3", "6", "12", "24"] as const;

function headline(busy: number, idle: number, open: number): string {
  if (!open) return "Nothing is open right now";
  if (!busy && !idle) return `${count(open)} session${open > 1 ? "s are" : " is"} open`;
  const working = busy ? `${count(busy)} session${busy > 1 ? "s are" : " is"} working` : "";
  const waiting = idle ? `${busy ? count(idle).toLowerCase() : count(idle)} ${busy ? "" : idle > 1 ? "sessions " : "session "}${idle > 1 ? "wait" : "waits"} for you` : "";
  return [working, waiting].filter(Boolean).join(" and ").replace(/ {2,}/g, " ");
}

const source = (showCost: boolean, plain: boolean): Source => ({
  title: "What is open, and what it is doing",
  figures: [
    { tag: "Recorded", name: "Working, or your turn", how: "Claude Code writes a small file for each session that is open, with its state. A session waiting for a permission counts as working: Claude Code does not record the question." },
    TERMS.heights,
    { tag: "Estimated", name: "Colors", how: "Each total divided between tool results, the conversation, and the setup, by length." },
    { tag: "Recorded", name: "What it is doing", how: "The last tool call or the last words in the transcript." },
    ...metricFigures(showCost, plain),
  ],
});

export function Now(): JSX.Element {
  const { sessions, byId, showCost, plain, refresh } = useApp();
  const asked = useRoute().params.get("hours") ?? "";
  const hours = HOURS.find((h) => h === asked) ?? "6";
  const lanes = useApi<LanesResponse>(`lanes/${hours}`, true, () => `next/lanes?from=${Date.now() - Number(hours) * 3_600_000}`);
  const d = lanes.data;
  const metrics = useApi<MetricsResponse>("next/metrics", true);
  const midnight = new Date(refresh.at).setHours(0, 0, 0, 0);

  const open = sessions.filter((s) => s.live !== "ended" && s.live !== "recent");
  const busy = open.filter((s) => s.live === "busy").length;
  const idle = open.filter((s) => s.live === "idle").length;
  const today = sessions.filter((s) => (s.lastActivityAt ?? 0) >= midnight);
  const spent = useApi<{ days: { day: number; cost: number[] }[] }>(showCost ? "next/days?days=1" : null, true).data?.days.at(-1)?.cost.reduce((a, b) => a + b, 0);

  const rows = useMemo(() => (d?.lanes ?? []).flatMap((lane) => {
    const s = byId.get(lane.sessionId);
    return s ? [{ lane, s }] : [];
  }).sort((a, b) => (b.s.lastActivityAt ?? 0) - (a.s.lastActivityAt ?? 0)), [d, byId]);
  const isOpen = new Set(open.map((s) => s.sessionId));
  const live = rows.filter(({ s }) => isOpen.has(s.sessionId));
  const closed = rows.filter(({ s, lane }) => !isOpen.has(s.sessionId) && lane.points.length);

  return (
    <>
      <Head
        title={<Say plain="Open sessions">{headline(busy, idle, open.length)}</Say>}
        aside={<>
          {showCost && spent !== undefined && <Fact name="Spent today" tip="Every call since midnight, at API list prices.">{usd(spent)}</Fact>}
          <Fact name="Active today" tip="Sessions in which something happened since midnight.">{today.length}</Fact>
          <SourceButton source={() => source(showCost, plain)} />
        </>}
      >
        Every session on one clock. The height is how much Claude was sent in each call{d ? `. A full row is ${scaleText(d.scale)}` : ""}.
      </Head>
      {!d ? (lanes.error ? <Problem text={lanes.error} retry={lanes.retry} /> : <Loading what="the last hours" />) : (
        <>
          {metrics.error && <Problem text={metrics.error} retry={metrics.retry} />}
          <div className="lanehead">
            <Segments label="Hours to show" value={hours} options={HOURS.map((h) => [h, `${h} hours`])} onChange={(h) => setParams({ hours: h === "6" ? null : h })} />
            <Clock from={d.from} to={d.to} />
            <MetricHeads />
          </div>
          <Lanes rows={live} from={d.from} to={d.to} full={d.scale.full} metrics={metrics.data} />
          {!live.length && <Empty>No session is open. The ones below ran in the last {hours} hours.</Empty>}
          {closed.length > 0 && <section className="sec"><h2>Closed since {clock(d.from)}</h2><Lanes rows={closed} from={d.from} to={d.to} full={d.scale.full} metrics={metrics.data} /></section>}
        </>
      )}
    </>
  );
}

function Clock({ from, to }: { from: number; to: number }): JSX.Element {
  const marks = [0, 1, 2, 3].map((i) => from + ((to - from) * i) / 3);
  return <div className="clock">{marks.map((t) => <span key={t}>{clock(t)}</span>)}</div>;
}

function doing(lane: Lane): string {
  const { doing: d } = lane;
  if (!d) return "";
  return `. ${d.kind === "tool" ? d.label || toolName(d.name) : d.label}`;
}

function Lanes({ rows, from, to, full, metrics }: { metrics: MetricsResponse | null; rows: { lane: Lane; s: SessionRow }[]; from: number; to: number; full: number }): JSX.Element {
  return (
    <ul className="lanes">
      {rows.map(({ lane, s }) => (
        <li key={s.sessionId}>
          <a className="lane" {...sessionLink(s.sessionId)}>
            <span>
              <b data-morph="title">{s.title}</b>
              <State of={s}>{`, ${relative(s.lastActivityAt)}${doing(lane)}`}</State>
            </span>
            <LaneShape lane={lane} from={from} to={to} full={full} />
            <Metrics of={s} more={metrics?.[s.sessionId]} />
          </a>
        </li>
      ))}
    </ul>
  );
}
