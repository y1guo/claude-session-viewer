import { useEffect, useMemo, useRef, useState } from "react";
import type { ContextPart, ContextResponse, DeepCall, DeepEvent, DeepTool, ReplayResponse, SpendResponse } from "../../shared/deep.js";
import type { AgentRow, SessionDetailResponse } from "../../shared/types.js";
import { originOf } from "../../web/ui.js";
import { Choice } from "../Choice.js";
import { useApi, useApp, type Source } from "../data.js";
import { CALL } from "../glossary.js";
import { dayTime, exact, LAYER, modelName, moment, plural, REBUILD, span, sum, tokens, toolName, usd } from "../format.js";
import { Landscape, useWidth } from "../Landscape.js";
import { go, sessionUrl, setParams, urlOf } from "../route.js";
import { Ran, RanAs } from "../Ran.js";
import { CauseStrip, Empty, Fact, linkTo, Loading, pct, Problem, replayPath, SourceButton, State, Swatch, tallness } from "../ui.js";
import { Causes, Heavy, shownSpend, spendSource, Tools, unpriced } from "./Spend.js";


export function SessionHead({ id, agent, records, aside }: { id: string; agent: string | null; records: boolean; aside?: React.ReactNode }): JSX.Element {
  const { byId, showCost } = useApp();
  const detail = useApi<SessionDetailResponse>(`sessions/${id}`, true).data;
  const session = detail?.session.sessionId === id ? detail.session : byId.get(id);
  const agentRow = agent ? detail?.agents.find((a) => a.agentId === agent) : undefined;
  const parent = detail?.parent;
  return (
    <>
      <nav className="crumbs" aria-label="Where this is">
        <a {...linkTo(urlOf("sessions"))}>Sessions</a>
        {parent && <a {...linkTo(sessionUrl(parent.sessionId))} data-tip="The session that started this one">{parent.title}</a>}
        {agent && <a {...linkTo(sessionUrl(id, {}, records ? "/records" : ""))}>{session?.title}</a>}
      </nav>
      <header className="head">
        <div>
          <h1 className="title">{agent ? (agentRow ? agentName(agentRow) : "Agent") : (session?.title ?? "Session")}</h1>
          <p>
            {session && !agent && <State of={session} />}
            {[agent ? (agentRow?.agentType ?? "Agent") : session?.projectGroup, session?.gitBranch, (agentRow?.startedAt ?? session?.startedAt) && dayTime((agentRow?.startedAt ?? session?.startedAt)!)].filter(Boolean).join(", ")}
            {session && !agent && `. ${originOf(session)}`}
          </p>
        </div>
        <div className="facts">
          {aside}
          {showCost && session && (agent ? <Fact name="Agent cost" tip="What this agent cost at the API list price.">{usd(agentRow?.costUsd)}</Fact>
            : session.rollup.agentCount ? (
              <>
                <Fact name="Cost, session itself" tip="What the session itself cost at the API list price, without its agents.">{usd(session.costUsd)}</Fact>
                <Fact name={`With ${plural(session.rollup.agentCount, "agent")}`} tip="The session and all of its agents together. The list of transcripts shows what each one cost.">{usd(session.rollup.costUsd)}</Fact>
              </>
            ) : <Fact name="Cost" tip="Every token at the API list price. A subscription is not billed this way.">{usd(session.costUsd)}</Fact>)}
          <div className="seg" role="group" aria-label="How to look at this session">
            <a {...linkTo(sessionUrl(id, { agent }))} aria-current={records ? undefined : "page"}>Replay</a>
            <a {...linkTo(sessionUrl(id, { agent }, "/records"))} aria-current={records ? "page" : undefined}>Records</a>
          </div>
        </div>
      </header>
      {detail && session === detail.session && detail.agents.length > 0 && (
        <div className="filebar">
          <Choice
            label="Transcript" value={agent ?? ""} onChange={(a) => go(sessionUrl(id, { agent: a }, records ? "/records" : ""))}
            options={[
              { value: "", name: "The session itself", note: showCost ? usd(detail.session.costUsd) : undefined },
              ...detail.agents.map((a) => ({ value: a.agentId, name: agentName(a), note: showCost ? usd(a.costUsd) : a.agentType ?? undefined })),
            ]}
          />
          <span className="small mute">{showCost ? "Open the list to see what each one cost" : plural(detail.agents.length, "agent")}</span>
        </div>
      )}
      {detail && session === detail.session && <Ran detail={detail} agent={agent} />}
    </>
  );
}
const agentName = (a: AgentRow): string => a.description ?? a.agentType ?? "Agent";

export function Replay({ id, params }: { id: string; params: URLSearchParams }): JSX.Element {
  const agent = params.get("agent");
  const replay = useApi<ReplayResponse>(replayPath(id, agent), true);
  const d = replay.data;
  const peak = d?.calls.length ? d.calls.reduce((a, b) => (b.context > a.context ? b : a)) : null;
  return (
    <>
      <SessionHead
        id={id} agent={agent} records={false}
        aside={d && peak && (
          <>
            <Fact name="Calls" tip={CALL.call[1]}>{exact(d.calls.length)}</Fact>
            <Fact name="Peak context" tip={`${CALL.peak[1]} ${modelName(peak.model)} can hold ${tokens(peak.limit)} tokens.`}>{tokens(peak.context)}<small>{` ${Math.round((peak.context / peak.limit) * 100)}% of ${tokens(peak.limit)}`}</small></Fact>
            <Fact name="First to last call" tip="Pauses are included.">{span(d.calls.at(-1)!.end - d.calls[0]!.ts)}</Fact>
          </>
        )}
      />
      {!d ? (replay.error ? <Problem text={replay.error} retry={replay.retry} /> : <Loading what="the replay" />)
        : d.calls.length ? <Scope id={id} agent={agent} data={d} fresh={replay.fresh} asked={Number(params.get("call")) || null} /> : <Empty>Claude was never called here, so there is nothing to replay. The records show what was written.</Empty>}
    </>
  );
}

function Scope({ id, agent, data, fresh, asked }: { id: string; agent: string | null; data: ReplayResponse; fresh: boolean; asked: number | null }): JSX.Element {
  const { calls, tools, events, file, scale } = data;
  const { plain } = useApp();
  const last = calls.length - 1;
  // The same ceiling as in the lists, so that the space left above is what is really free.
  const top = useMemo(() => scale.full * tallness(Math.max(...calls.map((c) => c.context)), scale.full), [calls, scale.full]);
  const [at, setAt] = useState(() => Math.max(0, Math.min(last, (asked ?? last + 1) - 1)));
  const [layer, setLayer] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const call = calls[at]!;
  const before = calls[at - 1];

  /** The call in the address that this page has dealt with, or wrote there; undefined before that. */
  const settled = useRef<number | null | undefined>(undefined);

  const seek = (i: number): void => {
    settled.current = asked;
    setPlaying(false);
    setAt(Math.max(0, Math.min(last, i)));
  };

  // An earlier answer can be too short for the call that was asked for, so look again in the new one.
  useEffect(() => {
    if (asked === settled.current) return;
    if (fresh) settled.current = asked;
    setAt(Math.max(0, Math.min(last, (asked ?? last + 1) - 1)));
    // A refresh that adds calls leaves the chosen one alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, fresh]);

  // The address follows the chosen call, so that a link to this moment can be copied.
  useEffect(() => {
    if (settled.current === undefined) return;
    const t = window.setTimeout(() => {
      const call = at === last ? null : at + 1;
      if (call === settled.current) return;
      settled.current = call;
      setParams({ call });
    }, 250);
    return () => window.clearTimeout(t);
  }, [at, last, fresh]);

  // The whole session plays in about half a minute, however long it is.
  useEffect(() => {
    if (!playing) return;
    const perMs = Math.max(3, calls.length / 30) / 1000;
    let from = performance.now();
    let owed = 0;
    let frame = requestAnimationFrame(function step(now) {
      owed += (now - from) * perMs;
      from = now;
      const whole = Math.floor(owed);
      if (whole) {
        owed -= whole;
        setAt((v) => Math.min(last, v + whole));
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, calls.length, last]);
  useEffect(() => {
    if (at === last) setPlaying(false);
  }, [at, last]);

  const jumps = useMemo(() => {
    const big = calls.map((c, i) => ({ i, d: Math.abs(c.context - (calls[i - 1]?.context ?? 0)) }));
    const floor = Math.max(8_000, [...big].sort((p, q) => q.d - p.d)[Math.min(24, big.length - 1)]?.d ?? 0);
    return big.filter((b) => b.i && b.d >= floor).map((b) => b.i);
  }, [calls]);
  const next = jumps.find((i) => i > at);

  const play = (): void => {
    if (!last) return;
    settled.current = asked;
    if (at === last) setAt(0);
    setPlaying((p) => !p);
  };
  const keys = useRef({ seek, play, at });
  keys.current = { seek, play, at };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open]") || el.closest("input:not(.scrub),select,textarea,[data-keys]")) return;
      const k = keys.current;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        k.seek(k.at + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1));
      } else if (e.key === " " && !el.closest("button,a")) {
        e.preventDefault();
        k.play();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <div className="scope">
        <div>
          <Landscape calls={calls} tools={tools} events={events} at={at} onAt={seek} layer={layer} limit={call.limit} scale={scale} top={top} />
          <div className="transport">
            <button className="btn pri" disabled={!last} onClick={play}>{playing ? "Pause" : "Play"}</button>
            <button className="btn" aria-label="Previous call" data-tip="Previous call, or ←" disabled={at === 0} onClick={() => seek(at - 1)}>‹</button>
            <button className="btn" aria-label="Next call" data-tip="Next call, or →" disabled={at === last} onClick={() => seek(at + 1)}>›</button>
            <button className="btn" data-tip="Go to the next call where what Claude was sent grew or shrank a lot." disabled={next === undefined} onClick={() => next !== undefined && seek(next)}>Next big change</button>
          </div>
        </div>
        <Core call={call} before={before} top={top} full={scale.full} layer={layer} onLayer={setLayer} />
      </div>
      <div className="moment">
        <Moment call={call} calls={calls} tools={tools} events={events} file={file.id} plain={plain} />
        <Inside file={file.id} call={call} layer={layer} playing={playing} />
      </div>
      {!agent && <Agents id={id} calls={calls} at={at} />}
      <Money id={id} agent={agent} />
    </>
  );
}

function Core({ call, before, top, full, layer, onLayer }: { call: DeepCall; before: DeepCall | undefined; top: number; full: number; layer: number | null; onLayer: (l: number | null) => void }): JSX.Element {
  return (
    <section className="core" aria-label="What Claude was sent">
      <div className={`tube ${layer === null ? "" : "focus"}`} aria-hidden="true">
        {LAYER.map((l, k) => <div key={l.key} className={layer === k ? "on" : ""} style={{ height: `${(call.layers[k]! / top) * 100}%`, background: `var(--${l.key})` }} />)}
        {[full, call.limit].filter((v) => v < top).map((v) => <i key={v} style={{ bottom: `${(v / top) * 100}%` }} />)}
      </div>
      <div className="lay">
        <div className="total">
          <span className="mute small">Sent to Claude in this call</span>
          <b>{exact(call.context)}</b>
          <span className="mute small">tokens, exact</span>
        </div>
        {[...LAYER.keys()].reverse().map((k) => {
          const l = LAYER[k]!;
          const change = before ? call.layers[k]! - before.layers[k]! : 0;
          const unsplit = !call.recorded && k < 2;
          if (unsplit && k === 1) return null;
          return (
            <button key={l.key} data-tip={l.what} aria-pressed={layer === k} onClick={() => onLayer(layer === k ? null : k)}>
              <Swatch of={l.key} />
              <span>{unsplit ? "Instructions and tools" : l.name}</span>
              <span className="num">{tokens(call.layers[k]!)}<em className={change < 0 ? "less" : ""}>{Math.abs(change) >= 50 ? `${change > 0 ? "+" : "−"}${tokens(Math.abs(change))}` : ""}</em></span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Agents under the calls that were made while they ran. */
function Agents({ id, calls, at }: { id: string; calls: DeepCall[]; at: number }): JSX.Element | null {
  const { showCost } = useApp();
  const detail = useApi<SessionDetailResponse>(`sessions/${id}`, true).data;
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const callAt = (ts: number): number => {
      let lo = 0;
      let hi = calls.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (calls[mid]!.ts < ts) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    return (detail?.session.sessionId === id ? detail.agents : [])
      .filter((a): a is AgentRow & { startedAt: number } => a.startedAt !== null)
      .map((a) => ({ a, from: Math.max(0, callAt(a.startedAt) - 1), to: Math.max(callAt(a.startedAt), callAt(a.lastActivityAt ?? a.startedAt)) }))
      // The dearest first; the bars show when each one ran.
      .sort((x, y) => (showCost ? (y.a.costUsd ?? 0) - (x.a.costUsd ?? 0) : 0));
  }, [detail, calls, id, showCost]);
  const children = detail?.session.sessionId === id ? detail.children : [];
  if (!rows.length && !children.length) return null;
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <section className="crew">
      {rows.length > 0 && (
        <>
          <h2>{plural(rows.length, "agent")} worked for this session</h2>
          <ul>
            <li className="self">
              <span className="name">The session itself</span>
              <RanAs usage={detail!.usage} />
              <span className="track"><i style={{ left: 0, width: "100%" }} /></span>
              <span className="num">{plural(calls.length, "call")}</span>
              {showCost && <span className="num cost">{usd(detail!.session.costUsd)}</span>}
            </li>
            {shown.map(({ a, from, to }) => (
              <li key={a.agentId}>
                <a className={at >= from && at <= to ? "on" : ""} {...linkTo(sessionUrl(id, { agent: a.agentId }))}>
                  <span className="name">{agentName(a)}</span>
                  <RanAs usage={a.usage} />
                  <span className="track"><i style={{ left: `${(from / calls.length) * 100}%`, width: `max(6px, ${((to - from) / calls.length) * 100}%)` }} /></span>
                  <span className="num mute">{plural(a.apiCalls, "call")}</span>
                  {showCost && <span className="num cost">{usd(a.costUsd)}</span>}
                </a>
              </li>
            ))}
          </ul>
          {rows.length > 6 && <button className="btn" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button>}
        </>
      )}
      {children.length > 0 && (
        <div className="children">
          <h2>{`It started ${plural(children.length, "other session")}`}</h2>
          <p>Each with its own agents. They are not part of the amounts on this page.</p>
          <ul>
            {children.map((c) => (
              <li key={c.sessionId}>
                <a {...linkTo(sessionUrl(c.sessionId))}>
                  <span className="name">{c.title}</span>
                  <RanAs usage={c.usage} />
                  <State of={c} />
                  <span className="num mute">{plural(c.rollup.apiCalls, "call")}</span>
                  {showCost && <span className="num cost">{usd(c.rollup.costUsd)}</span>}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** What the money of this session went to, as the Spend page tells it for all of them. */
function Money({ id, agent }: { id: string; agent: string | null }): JSX.Element | null {
  const { showCost, plain } = useApp();
  const detail = useApi<SessionDetailResponse>(`sessions/${id}`, true).data;
  const answer = useApi<SpendResponse>(showCost ? `next/spend?${new URLSearchParams({ session: id, ...(agent ? { agent } : {}) })}` : null);
  const d = useMemo(() => shownSpend(answer.data, plain), [answer.data, plain]);
  if (!d && answer.error) return <Problem text={answer.error} retry={answer.retry} />;
  if (!d || !sum(d.total)) return null;
  const names = new Map(detail?.session.sessionId === id ? detail.agents.map((a) => [a.agentId, agentName(a)]) : []);
  const all = !agent && names.size > 0;
  return (
    <section className="money">
      <header className="boxhead">
        <h2>{`${usd(sum(d.total))}, and what it went to`}</h2>
        <SourceButton source={() => spendSource(plain)} />
      </header>
      {(all || d.unpriced > 0) && <p>{[all && "The session with its agents.", d.unpriced > 0 && unpriced(d.unpriced)].filter(Boolean).join(" ")}</p>}
      <Causes cost={d.total} />
      <Tools d={d} />
      <Heavy d={d} where={(a) => (a ? names.get(a) ?? "An agent" : "The session itself")} />
    </section>
  );
}

function why(c: DeepCall, paid: string): string | null {
  switch (c.cause) {
    case null: return null;
    case "compact": return "The conversation was compacted just before this call: a summary took the place of everything older.";
    case "hour": return `Nothing was sent for ${span(c.gap)}. The cache lasts an hour at most, so ${tokens(c.redo)} tokens had to be sent again${paid}.`;
    case "pause": return `Nothing was sent for ${span(c.gap)}, and the cache had expired, so ${tokens(c.redo)} tokens had to be sent again${paid}.`;
    case "model": return `The model changed. Each model has its own cache, so ${tokens(c.redo)} tokens had to be sent again${paid}.`;
    case "setup": return `The instructions or tools changed, which empties the cache: ${tokens(c.redo)} tokens were sent again${paid}.`;
    case "other": return `The cache no longer held ${tokens(c.redo)} tokens and they were sent again${paid}. The records do not say why.`;
  }
}

function Moment({ call, calls, tools, events, file, plain }: { call: DeepCall; calls: DeepCall[]; tools: DeepTool[]; events: DeepEvent[]; file: number; plain: boolean }): JSX.Element {
  const mine = useMemo(() => tools.filter((t) => t.seq === call.seq), [tools, call.seq]);
  const heard = useMemo(() => events.filter((e) => e.seq === call.seq && e.kind !== "compact"), [events, call.seq]);
  const took = call.start ? call.end - call.start : null;
  const ends = mine.map((t) => t.end).filter((t): t is number => t !== null);
  const toolTime = ends.length ? Math.max(...ends) - Math.min(...mine.map((t) => t.start)) : null;
  const reason = why(call, call.cost ? `, for ${usd(call.cost[3])}` : "");

  const source = (): Source => ({
    title: `Call ${call.seq + 1}`,
    figures: [
      { tag: "Recorded", name: "Tokens and times", how: "Reused, new and written tokens are the usage the API returned with this reply. Together, reused and new are everything Claude was sent." },
      { tag: "Recorded", name: "What Claude did", how: "Its own words, and the descriptions it gave its tool calls." },
      { tag: "Estimated", name: "The six layers", how: call.recorded ? "The recorded request says which messages were sent. The exact total is divided between them by length, which is usually right to within about 10%." : "This version of Claude Code did not record its requests. The layers are rebuilt from the messages before this call, and what is left over is counted as instructions and tools." },
      ...(call.cost ? [{ tag: "Calculated" as const, name: "Cost", how: `The tokens above at the API list price of ${modelName(call.model)}. A subscription is not billed this way.` }] : []),
      ...(call.cause && !plain ? [{ tag: "Interpretation" as const, name: REBUILD[call.cause], how: "Worked out from what changed since the previous call: a compaction, the model, the instructions, or the time that had passed." }] : []),
    ],
    lines: [
      ...heard.map((e) => ({ file, n: e.line, what: e.kind === "prompt" ? "Your message" : e.kind === "auto" ? "Message from Claude Code" : e.label })),
      { file, n: call.line, what: "Claude’s reply" },
      ...(call.lastLine !== call.line ? [{ file, n: call.lastLine, what: "The end of the reply" }] : []),
      ...mine.flatMap((t) => (t.resultLine === null ? [] : [{ file, n: t.resultLine, what: `Result of ${t.name}` }])),
    ],
  });

  return (
    <section className="box">
      <div className="boxhead">
        <p className="mute small">{`Call ${call.seq + 1} of ${calls.length}, ${moment(call.ts)}, ${modelName(call.model)}${call.effort ? `, ${call.effort} effort` : ""}${call.fast ? ", fast" : ""}`}</p>
        <SourceButton source={source} />
      </div>
      {heard.map((e) => <blockquote key={e.line} className={e.kind}><span className="small mute">{e.kind === "prompt" ? "You wrote" : e.kind === "auto" ? "Claude Code sent" : e.kind === "retry" ? "The API had to be tried again" : e.kind === "pr" ? "Linked" : "Error"}</span>{e.label}</blockquote>)}
      <h2 className="says">{call.say ?? (plain ? "No words in this reply" : mine.length ? "Claude used its tools without a word" : "Claude was thinking")}</h2>
      <div className="facts small">
        <Fact name={CALL.reused[0]} tip={CALL.reused[1]}>{tokens(call.read)}</Fact>
        <Fact name={CALL.fresh[0]} tip={CALL.fresh[1]}>{tokens(call.input + call.write)}</Fact>
        <Fact name={CALL.written[0]} tip={`${CALL.written[1]}${call.thinking ? ` ${exact(call.thinking)} of them were thinking.` : ""}`}>{tokens(call.output)}</Fact>
        {took !== null && <Fact name={CALL.took[0]} tip={CALL.took[1]}>{span(took)}</Fact>}
        {toolTime !== null && <Fact name={CALL.tools[0]} tip={CALL.tools[1]}>{span(toolTime)}</Fact>}
        {call.cost && <Fact name="Cost" tip="This call at the API list price.">{usd(sum(call.cost))}</Fact>}
      </div>
      {call.cost && <CauseStrip cost={call.cost} />}
      {reason && !plain && <p className="why">{reason}</p>}
      {mine.length > 0 && (
        <ul className="did">
          {mine.map((t) => (
            <li key={t.id} className={t.error ? "failed" : ""}>
              <b>{toolName(t.name)}</b>
              <span>{t.label || "No description"}</span>
              <span className="num mute">{t.end === null ? "No result yet" : `${t.error ? "Failed, " : ""}${span(t.end - t.start)}${t.tokens ? `, ${tokens(t.tokens)}` : ""}`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const PART: Record<string, string> = { text: "Text", thinking: "Thinking", tool_use: "Tool call", server_tool_use: "Tool call", tool_result: "Tool result", reminder: "Reminder", system: "Instructions", tool: "Tool definition", image: "Image", document: "Document", summary: "Summary of older messages", tool_addition: "Tools added", tool_removal: "Tools removed" };
const partName = (p: ContextPart): string => [PART[p.type] ?? p.type.replace(/_/g, " "), p.name && toolName(p.name)].filter(Boolean).join(", ");

/** The request itself, part by part, in the order Claude read it. */
function Inside({ file, call, layer, playing }: { file: number; call: DeepCall; layer: number | null; playing: boolean }): JSX.Element {
  const { openSource } = useApp();
  // Wait for the hand to rest: a request is read from the transcript each time.
  const [seq, setSeq] = useState(call.seq);
  useEffect(() => {
    if (playing) return;
    const t = window.setTimeout(() => setSeq(call.seq), 110);
    return () => window.clearTimeout(t);
  }, [call.seq, playing]);
  const answer = useApi<ContextResponse>(`next/context/${file}/${seq}`, true);
  const [order, setOrder] = useState<"size" | "place">("size");
  const [chosen, setChosen] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const d = answer.data;
  const parts = d?.parts ?? [];
  useEffect(() => setChosen(null), [seq]);

  const listed = useMemo(() => {
    const all = parts.map((p, i) => ({ p, i })).filter(({ p }) => layer === null || p.layer === layer);
    return order === "size" ? all.sort((x, y) => y.p.tokens - x.p.tokens) : all;
  }, [parts, layer, order]);
  const shown = more ? listed.slice(0, 400) : listed.slice(0, 9);
  const max = Math.max(1, ...listed.map(({ p }) => p.tokens));
  const open = (i: number): void => {
    const p = parts[i]!;
    openSource({ title: partName(p), lines: [{ file, n: p.line, what: `${partName(p)}, about ${tokens(p.tokens)} tokens` }] });
  };

  return (
    <section className="box">
      <div className="boxhead">
        <div>
          <p className="mute small">{d?.recorded ? `Exactly what Claude read, ${plural(d.messages, "message")}${d.missing ? `, ${d.missing} of them not in the transcript` : ""}` : "What Claude read"}</p>
          <h2>{layer === null ? "Inside the context" : LAYER[layer]!.name}</h2>
        </div>
        {d?.recorded && (
          <div className="seg" role="group" aria-label="Order">
            <button aria-pressed={order === "size"} onClick={() => setOrder("size")}>Largest</button>
            <button aria-pressed={order === "place"} onClick={() => setOrder("place")}>In order</button>
          </div>
        )}
      </div>
      {!d ? (answer.error ? <Problem text={answer.error} retry={answer.retry} /> : <Loading what="the request" />)
        : !d.recorded ? <Empty>This session ran on a version of Claude Code that did not record its requests, so the exact messages of a call cannot be shown. The layers above are rebuilt from the conversation.</Empty>
        : (
          <>
            <Strata parts={parts} layer={layer} chosen={chosen} onChoose={setChosen} onOpen={open} />
            <ol className="parts">
              {shown.map(({ p, i }) => (
                <li key={i}>
                  <button className={chosen === i ? "on" : ""} onPointerEnter={() => setChosen(i)} onFocus={() => setChosen(i)} onClick={() => open(i)}>
                    <span className="what"><Swatch of={LAYER[p.layer]!.key} /><b>{partName(p)}</b><span className="mute">{p.preview}</span></span>
                    <span className="num">{tokens(p.tokens)}</span>
                    <span className="bar"><i style={{ ...pct(p.tokens / max), background: `var(--${LAYER[p.layer]!.key})` }} /></span>
                  </button>
                </li>
              ))}
            </ol>
            {listed.length > 9 && <button className="btn" onClick={() => setMore(!more)}>{more ? "Show fewer" : `Show ${listed.length > 400 ? "400 of " : "all "}${exact(listed.length)}`}</button>}
          </>
        )}
    </section>
  );
}

function Strata({ parts, layer, chosen, onChoose, onOpen }: { parts: ContextPart[]; layer: number | null; chosen: number | null; onChoose: (i: number | null) => void; onOpen: (i: number) => void }): JSX.Element {
  const [box, width] = useWidth<HTMLDivElement>();
  const edges = useMemo(() => {
    const all = Math.max(1, sum(parts.map((p) => p.tokens)));
    let x = 0;
    return parts.map((p) => {
      const from = x;
      x += (p.tokens / all) * width;
      return [from, x] as const;
    });
  }, [parts, width]);
  const p = chosen === null ? null : parts[chosen];
  const find = (clientX: number): number => {
    const x = clientX - box.current!.getBoundingClientRect().left;
    const i = edges.findIndex(([, to]) => x < to);
    return i < 0 ? parts.length - 1 : i;
  };
  return (
    <div className="strata" data-keys>
      <div
        ref={box} className="bandstrip" tabIndex={0} role="slider" aria-label="Parts of the request in order" aria-valuemin={1} aria-valuemax={parts.length} aria-valuenow={(chosen ?? 0) + 1} aria-valuetext={p ? `${partName(p)}, ${tokens(p.tokens)} tokens` : "Nothing chosen"}
        onPointerMove={(e) => onChoose(find(e.clientX))} onClick={(e) => onOpen(find(e.clientX))}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            onChoose(Math.max(0, Math.min(parts.length - 1, (chosen ?? -1) + (e.key === "ArrowRight" ? 1 : -1))));
          } else if (e.key === "Enter" && chosen !== null) onOpen(chosen);
        }}
      >
        <svg width={width} height="56" aria-hidden="true">
          {parts.map((part, i) => {
            const [from, to] = edges[i]!;
            const w = to - from;
            return w < 0.25 ? null : <rect key={i} x={from} width={Math.max(0.5, w > 3 ? w - 1 : w)} height="56" fill={`var(--${LAYER[part.layer]!.key})`} opacity={layer !== null && part.layer !== layer ? 0.16 : i % 2 ? 0.82 : 1} />;
          })}
          {chosen !== null && edges[chosen] && <rect className="pick" x={Math.max(1, edges[chosen]![0] - 1)} y="1" width={Math.max(3, edges[chosen]![1] - edges[chosen]![0] + 1)} height="54" />}
        </svg>
      </div>
      <p className="peek">{p ? <><b>{partName(p)}</b> {tokens(p.tokens)}. {p.preview}</> : <span className="mute">Point at a band to read it, press it to open the record.</span>}</p>
    </div>
  );
}

