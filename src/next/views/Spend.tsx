import { useMemo, useState } from "react";
import { CAUSES, type CauseSplit, type SetupResponse, type SpendResponse } from "../../shared/deep.js";
import { useApi, useApp, type Source } from "../data.js";
import { CALL } from "../glossary.js";
import { CAUSE, dayName, exact, hardlyUsed, modelName, plainSplit, plural, span, sum, tokens, toolName, usd } from "../format.js";
import { useWidth } from "../Landscape.js";
import { sessionUrl, setParams, urlOf } from "../route.js";
import { CauseStrip, Empty, Fact, Head, Loading, linkTo, Problem, Say, sessionLink, SourceButton } from "../ui.js";
import { Ranges, rangeStart } from "./MapView.js";

const share = (n: number, of: number): string => `${Math.round((n / Math.max(of, 1e-9)) * 100)}%`;

export const unpriced = (calls: number): string => `${plural(calls, "call")} used a model without a known price and ${calls === 1 ? "is" : "are"} left out.`;

export const spendSource = (plain: boolean): Source => ({
  title: "What the money went to",
  figures: [
    { tag: "Recorded", name: "Tokens", how: "The usage the API returned with each reply. A reply written over several lines, or copied into another transcript, is counted once." },
    { tag: "Calculated", name: "Amounts", how: "Those tokens at the API list prices, changeable in the configuration. A subscription is not billed this way, so read them as weight, not as an invoice." },
    { tag: "Calculated", name: "Carrying, new material, writing", how: "Tokens read from the cache; tokens sent outside it or written to it; tokens Claude wrote, with web searches." },
    ...(plain ? [] : [{ tag: "Interpretation" as const, name: "Rebuilding", how: "When a call finds less than half of the previous context in the cache, and nothing was compacted, the part that was missing counts as paid for again." }]),
    { tag: "Estimated", name: "Tools and results", how: "A result’s share of the context by its length, multiplied by the later calls that read it again, until a compaction or the end of the time shown. The price of taking it in the first time is not included." },
  ],
});

/** Without interpretations, what was paid again for a lost cache is not told apart. */
export function shownSpend(r: SpendResponse | null, plain: boolean): SpendResponse | null {
  const flat = <T extends { cost: CauseSplit }>(x: T): T => ({ ...x, cost: plainSplit(x.cost) });
  return r && plain ? { ...r, total: plainSplit(r.total), days: r.days.map(flat) } : r;
}

export function Spend({ params }: { params: URLSearchParams }): JSX.Element {
  const { showCost, plain } = useApp();
  const range = params.get("range") ?? "7";
  const day = Number(params.get("day")) || null;
  const bounds = (): string => (day ? `from=${day}&to=${new Date(day).setHours(24, 0, 0, 0) - 1}` : `from=${rangeStart(range)}`);
  const answer = useApi<SpendResponse>(showCost ? `spend/${day ?? range}` : null, true, () => `next/spend?${bounds()}`);
  const setup = useApi<SetupResponse>(showCost && !day ? `setup/${range}` : null, true, () => `next/setup?from=${rangeStart(range)}`).data;
  const d = useMemo(() => shownSpend(answer.data, plain), [answer.data, plain]);
  if (!showCost) return <Empty>Costs are switched off in the configuration, so there is nothing to show here.</Empty>;
  const total = d ? sum(d.total) : 0;
  const top = d ? CAUSES.map((k, i) => [k, d.total[i]!] as const).sort((a, b) => b[1] - a[1])[0]! : null;
  const when = day ? `on ${dayName(day)}` : range === "all" ? "in all" : range === "1" ? "in 24 hours" : `in ${range} days`;

  return (
    <>
      <Head
        title={d ? <Say plain={`${usd(total)} ${when}`}>{`${usd(total)} ${when}, ${top && total ? `${top[1] > total / 2 ? "mostly" : "above all"} ${{ carry: "to carry conversations", fresh: "to take in new material", out: "for what Claude wrote", redo: "to rebuild lost caches" }[top[0]]}` : "nothing spent"}`}</Say> : "Spend"}
        aside={<>
          {d && <Fact name="Calls" tip={CALL.call[1]}>{exact(d.calls)}</Fact>}
          {d && d.calls > 0 && <Fact name="A call" tip="What one call cost on average.">{usd(total / d.calls)}</Fact>}
          <SourceButton source={() => spendSource(plain)} />
        </>}
      >
        At API list prices. A subscription is not billed this way.{d?.unpriced ? ` ${unpriced(d.unpriced)}` : ""}
      </Head>
      <div className="filters">
        <Ranges value={day ? "" : range} fallback="7" />
        {day && <button className="btn" onClick={() => setParams({ day: null })}>{`${dayName(day)}  ×`}</button>}
      </div>
      {!d ? (answer.error ? <Problem text={answer.error} retry={answer.retry} /> : <Loading what="the spend" />) : !d.calls ? <Empty>Nothing ran in this time.</Empty> : (
        <>
          <Causes cost={d.total} />
          {d.days.length > 1 && <Days days={d.days} />}
          {!plain && !day && <Findings d={d} setup={setup} total={total} />}
          <div className="columns">
            <Sessions d={d} />
            <div>
              <Models d={d} />
              <Tools d={d} />
            </div>
          </div>
          <Heavy d={d} />
        </>
      )}
    </>
  );
}

export function Causes({ cost }: { cost: CauseSplit }): JSX.Element {
  const { plain } = useApp();
  const total = sum(cost);
  return (
    <section aria-label="By cause">
      <div className="causes" aria-hidden="true">
        {CAUSES.map((k, i) => <div key={k} className={`c-${k}`} style={{ flexGrow: Math.max(0.001, cost[i]! / total) }} />)}
      </div>
      <dl className="keys">
        {CAUSES.map((k, i) => (plain && k === "redo" ? null : (
          <div key={k}>
            <dt><i className={`sw c-${k}`} />{CAUSE[k].name}</dt>
            <dd><b>{usd(cost[i])}</b> <span className="mute">{share(cost[i]!, total)}</span></dd>
            <dd className="small mute">{CAUSE[k].what}</dd>
          </div>
        )))}
      </dl>
    </section>
  );
}

function Days({ days }: { days: SpendResponse["days"] }): JSX.Element {
  const [box, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const all = useMemo(() => {
    const byDay = new Map(days.map((d) => [d.day, d]));
    const out: SpendResponse["days"] = [];
    for (let t = new Date(days[0]!.day); t.getTime() <= days.at(-1)!.day; t.setDate(t.getDate() + 1)) out.push(byDay.get(t.getTime()) ?? { day: t.getTime(), cost: [0, 0, 0, 0], calls: 0 });
    return out;
  }, [days]);
  const H = 150;
  const max = Math.max(...all.map((d) => sum(d.cost)), 0.01);
  const w = width / all.length;
  const bar = Math.min(56, Math.max(2, w - 4));
  const every = Math.ceil(70 / Math.max(1, w));
  const h = hover === null ? null : all[hover];
  return (
    <section className="sec">
      <h2>Day by day</h2>
      <div className="days" ref={box} onPointerLeave={() => setHover(null)}>
        <svg width={width} height={H + 24} role="group" aria-label={`Spend per day, at most ${usd(max)}`}>
          <line className="floor" x1="0" x2={width} y1={H} y2={H} />
          {all.map((d, i) => {
            let y = H;
            return (
              <g
                key={d.day} className={hover === null || hover === i ? "" : "dim"} role="button" tabIndex={d.calls ? 0 : -1} aria-label={`${dayName(d.day)}, ${usd(sum(d.cost))}, ${plural(d.calls, "call")}`}
                onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => d.calls && setParams({ day: d.day })}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setParams({ day: d.day }))}
              >
                <rect x={i * w} width={w} height={H + 24} fill="transparent" />
                {CAUSES.map((k, c) => {
                  const height = (d.cost[c]! / max) * (H - 8);
                  y -= height;
                  return <rect key={k} className={`f-${k}`} x={i * w + (w - bar) / 2} y={y} width={bar} height={Math.max(0, height - (height > 3 ? 1 : 0))} />;
                })}
                {i % every === 0 && <text x={i * w + w / 2} y={H + 18} textAnchor={i === 0 && w < 70 ? "start" : "middle"}>{dayName(d.day).replace(/^\w+, /, "")}</text>}
              </g>
            );
          })}
        </svg>
        {h && <div className="tip" style={{ left: Math.max(0, Math.min(width - 236, hover! * w + w / 2 + 12)) }}><b>{`${dayName(h.day)}, ${usd(sum(h.cost))}`}</b><span>{h.calls ? `${plural(h.calls, "call")}. Press to see only this day.` : "Nothing ran"}</span></div>}
      </div>
    </section>
  );
}

function Findings({ d, setup, total }: { d: SpendResponse; setup: SetupResponse | null; total: number }): JSX.Element | null {
  const paused = d.rebuilds.filter((r) => r.cause === "hour" || r.cause === "pause");
  const lost = sum(paused.map((r) => r.cost));
  const worst = paused[0];
  const idle = (setup?.items ?? []).filter(hardlyUsed);
  const idleCost = sum(idle.map((i) => i.cost));
  const result = d.results[0];
  const list: { cost: number; title: string; text: string; link: ReturnType<typeof linkTo>; go: string }[] = [];
  if (d.setup > total * 0.02) list.push({ cost: d.setup, title: "The setup was sent with every call", text: `Instructions, tools and rules were ${share(d.setup, total)} of everything, before anyone said a word.`, link: linkTo(urlOf("setup")), go: "See what is in it" });
  if (idleCost > total * 0.005) list.push({ cost: idleCost, title: `${plural(idle.length, "tool server")} hardly ever used`, text: `${idle.slice(0, 3).map((i) => i.name).join(", ")}${idle.length > 3 ? " and others" : ""} were described to Claude in every call and used in at most one transcript in twenty.`, link: linkTo(urlOf("setup")), go: "Try without them" });
  if (worst && lost > total * 0.005) list.push({ cost: lost, title: "Pauses that outlived the cache", text: `${plural(paused.length, "time")}, a session went on after its cache had expired and sent everything again. The dearest came after ${span(worst.gap)}.`, link: linkTo(sessionUrl(worst.sessionId, { agent: worst.agentId, call: worst.seq + 1 })), go: "Open that call" });
  if (result && result.cost > total * 0.005) list.push({ cost: result.cost, title: "One result, carried a long way", text: `${result.name} returned ${tokens(result.tokens)} tokens, and ${plural(result.carried, "later call")} read them again.`, link: linkTo(sessionUrl(result.sessionId, { agent: result.agentId, call: result.seq + 1 })), go: "Open that call" });
  if (!list.length) return null;
  return (
    <section className="sec">
      <h2>Worth a look</h2>
      <ul className="finds">
        {list.sort((a, b) => b.cost - a.cost).map((f) => (
          <li key={f.title}><b>{usd(f.cost)}</b><div><h3>{f.title}</h3><p>{f.text}</p></div><a className="btn" {...f.link}>{f.go}</a></li>
        ))}
      </ul>
    </section>
  );
}

function Sessions({ d }: { d: SpendResponse }): JSX.Element {
  const { byId } = useApp();
  const [all, setAll] = useState(false);
  const max = sum(d.sessions[0]?.cost ?? [0]);
  return (
    <section className="sec">
      <h2>By session</h2>
      <ul className="ranks">
        {d.sessions.slice(0, all ? 200 : 12).map((s) => (
          <li key={s.sessionId}>
            <a {...sessionLink(s.sessionId)}>
              <span className="name" data-morph="title">{byId.get(s.sessionId)?.title ?? s.sessionId}</span>
              <span className="num">{usd(sum(s.cost))}</span>
              <CauseStrip cost={s.cost} of={max} />
            </a>
          </li>
        ))}
      </ul>
      {d.sessions.length > 12 && <button className="btn" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${d.sessions.length > 200 ? "the first 200" : `all ${d.sessions.length}`}`}</button>}
    </section>
  );
}

function Models({ d }: { d: SpendResponse }): JSX.Element {
  const max = sum(d.models[0]?.cost ?? [0]);
  return (
    <section className="sec">
      <h2>By model</h2>
      <ul className="ranks">
        {d.models.map((m) => (
          <li key={m.model}><div><span className="name">{modelName(m.model)} <span className="mute small">{plural(m.calls, "call")}</span></span><span className="num">{usd(sum(m.cost))}</span><CauseStrip cost={m.cost} of={max} /></div></li>
        ))}
      </ul>
    </section>
  );
}

export function Tools({ d }: { d: SpendResponse }): JSX.Element | null {
  if (!d.tools.length) return null;
  return (
    <section className="sec">
      <h2>By tool</h2>
      <p>What it cost to keep reading the results, after the first time.</p>
      <table>
        <thead><tr><th>Tool</th><th>Uses</th><th data-tip="Of its uses, how many returned an error.">Failed</th><th data-tip="The average, from start to result. Time spent waiting for you to allow it is part of it.">A use took</th><th data-tip="What it cost to read its results again in later calls. An estimate by length.">Carried</th></tr></thead>
        <tbody>
          {d.tools.slice(0, 10).map((t) => (
            <tr key={t.name}><th scope="row">{toolName(t.name)}</th><td>{exact(t.calls)}</td><td>{t.errors ? share(t.errors, t.calls) : ""}</td><td>{span(t.ms / t.calls)}</td><td>{usd(t.carry)}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** `where` names the transcript, for a page that is about one session. */
export function Heavy({ d, where }: { d: SpendResponse; where?: (agentId: string | null) => string }): JSX.Element | null {
  const { byId } = useApp();
  const [all, setAll] = useState(false);
  if (!d.results.length) return null;
  return (
    <section className="sec">
      <h2>Results that were carried furthest</h2>
      <p>A long result is read again by every call after it, until the conversation is compacted.</p>
      <div className="wide">
        <table>
          <thead><tr><th>Result</th><th>{where ? "In" : "Session"}</th><th>Tokens</th><th data-tip="How many later calls had this result in their context.">Read again</th><th data-tip="What reading it again in those calls cost. An estimate by length.">Cost</th></tr></thead>
          <tbody>
            {d.results.slice(0, all ? 60 : 8).map((r) => (
              <tr key={`${r.sessionId}${r.agentId}${r.seq}${r.label}${r.cost}`}>
                <th scope="row"><a {...linkTo(sessionUrl(r.sessionId, { agent: r.agentId, call: r.seq + 1 }))}>{r.name}{r.label ? `: ${r.label}` : ""}</a></th>
                <td className="t">{where ? where(r.agentId) : <>{byId.get(r.sessionId)?.title ?? ""}{r.agentId ? ", in an agent" : ""}</>}</td><td>{tokens(r.tokens)}</td><td>{plural(r.carried, "time")}</td><td>{usd(r.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {d.results.length > 8 && <button className="btn" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${d.results.length}`}</button>}
    </section>
  );
}
