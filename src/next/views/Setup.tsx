import { useMemo, useState } from "react";
import type { SetupItem, SetupResponse } from "../../shared/deep.js";
import { useApi, useApp, type Source } from "../data.js";
import { CALL } from "../glossary.js";
import { exact, hardlyUsed, isBuiltIn, plural, sum, tokens, usd } from "../format.js";
import { useRoute } from "../route.js";
import { Empty, Fact, Head, Loading, pct, Problem, Say, SourceButton, Swatch } from "../ui.js";
import { Ranges, rangeStart } from "./MapView.js";

const source = (showCost: boolean): Source => ({
  title: "What every call carries",
  figures: [
    { tag: "Recorded", name: "What was loaded", how: "Claude Code records the instructions and tool definitions of each request, and what it added to the conversation: instruction files, skills, and the names of tools it can load later." },
    { tag: "Estimated", name: "Tokens", how: "The exact size of each call, divided by the length of its parts. The average over the calls that carried the item." },
    ...(showCost ? [{ tag: "Calculated" as const, name: "Cost", how: "Those tokens at the price each call paid for the front of its context, almost always the low price of a cache read. Reminders and other small additions are not listed, so the sum is a little lower than on the Spend page." }] : []),
    { tag: "Recorded", name: "Used", how: "Transcripts with at least one call to a tool of that server. For rules and skills nothing records whether Claude relied on them, so the page does not say." },
    { tag: "Interpretation", name: "The total without them", how: "Assumes the sessions would have gone the same way without the items you switch off." },
  ],
});

export function Setup(): JSX.Element {
  const { showCost, plain } = useApp();
  const range = useRoute().params.get("range") ?? "7";
  const answer = useApi<SetupResponse>(`setup/${range}`, true, () => `next/setup?from=${rangeStart(range)}`);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const d = answer.data;
  const items = useMemo(() => d?.items ?? [], [d]);
  const perCall = (list: SetupItem[]): number => sum(list.map((i) => (i.tokens * i.calls) / Math.max(1, d?.calls ?? 1)));
  const gone = items.filter((i) => off.has(i.id));
  const cost = sum(items.map((i) => i.cost));
  const unused = items.filter(hardlyUsed);
  const max = Math.max(1, ...items.map((i) => (showCost ? i.cost : i.tokens)));
  const flip = (id: string): void => setOff((o) => {
    const n = new Set(o);
    if (!n.delete(id)) n.add(id);
    return n;
  });
  const shown = all ? items : items.slice(0, 24);

  return (
    <>
      <Head
        title={d ? <Say plain="Overhead">{`${tokens(Math.round(perCall(items)))} tokens before anyone says a word`}</Say> : "Overhead"}
        aside={<>
          {d && <Fact name="Calls" tip={CALL.call[1]}>{exact(d.calls)}</Fact>}
          <SourceButton source={() => source(showCost)} />
        </>}
      >
        Instructions, tools and rules go with every single call. Switch things off to see what they weigh. This page changes nothing in Claude.
      </Head>
      <div className="filters">
        <Ranges value={range} fallback="7" />
        {!plain && unused.length > 0 && <button className="btn" onClick={() => setOff(new Set(unused.map((i) => i.id)))}>Switch off what is hardly used</button>}
        {off.size > 0 && <button className="btn" onClick={() => setOff(new Set())}>Switch all on</button>}
      </div>
      {!d ? (answer.error ? <Problem text={answer.error} retry={answer.retry} /> : <Loading what="the setup" />) : !items.length ? <Empty>No call in this time recorded its setup. Claude Code does so from version 2.1.300.</Empty> : (
        <div className="set">
          <div>
            <ul className="items">
              {shown.map((i) => {
                const on = !off.has(i.id);
                return (
                  <li key={i.id} className={on ? "" : "off"}>
                    {isBuiltIn(i) ? <span className="lock mute small">Always</span> : <button className="toggle" role="switch" aria-checked={on} aria-label={i.name} onClick={() => flip(i.id)}><i aria-hidden="true" /></button>}
                    <div className="what">
                      <span className="name"><Swatch of={i.layer} /><b data-tip={i.name}>{i.name.startsWith("/") ? i.name.split("/").slice(-2).join("/") : i.name}</b></span>
                      <span className="mute small">
                        {i.detail}. {i.used === null ? `Loaded in ${plural(i.loaded, "transcript")}` : i.used ? `Used in ${exact(i.used)} of ${plural(i.loaded, "transcript")}` : `Never used in ${plural(i.loaded, "transcript")}`}
                        {i.children && <button className="quiet" aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? null : i.id)}>{open === i.id ? "Hide its tools" : `Its ${plural(i.children.length, "tool")}`}</button>}
                      </span>
                    </div>
                    <span className="bar"><i style={{ ...pct((showCost ? i.cost : i.tokens) / max), background: `var(--${i.layer})` }} /></span>
                    <span className="num">{tokens(i.tokens)}{showCost && <small>{usd(i.cost)}</small>}</span>
                    {open === i.id && <ul className="kids">{i.children!.map((k) => <li key={k.name}><span>{k.name.replace(/^mcp__.+?__/, "")}</span><span className="mute">{k.uses ? plural(k.uses, "use") : "Never used"}</span><span className="num">{tokens(k.tokens)}</span></li>)}</ul>}
                  </li>
                );
              })}
            </ul>
            {items.length > 24 && <button className="btn" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</button>}
          </div>
          <aside className="total" aria-live="polite">
            <span className="mute">An average call carries</span>
            <b>{tokens(Math.round(perCall(items) - perCall(gone)))}</b>
            <div className="stack" aria-hidden="true">{items.map((i) => <i key={i.id} style={{ flexGrow: off.has(i.id) ? 0 : i.tokens * i.calls, background: `var(--${i.layer})` }} />)}</div>
            <p>{off.size ? <><Say plain={`${tokens(Math.round(perCall(gone)))} fewer tokens a call.`}>{`${tokens(Math.round(perCall(gone)))} fewer tokens in every call.`}</Say>{showCost && ` ${usd(sum(gone.map((i) => i.cost)))} less over this time.`}</> : showCost ? `${usd(cost)} over this time, for the setup alone.` : "Nothing is switched off."}</p>
          </aside>
        </div>
      )}
    </>
  );
}
