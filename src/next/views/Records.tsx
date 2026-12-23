import { useEffect, useMemo, useRef, useState } from "react";
import type { LinesResponse, ReplayResponse } from "../../shared/deep.js";
import type { SessionDetailResponse } from "../../shared/types.js";
import { Choice } from "../Choice.js";
import { useApi, useApp } from "../data.js";
import { bytes, clock, exact, moment, plural } from "../format.js";
import { useSearch } from "../Palette.js";
import { RawLine } from "../Raw.js";
import { go, sessionUrl, setParams, useKept, useRoute } from "../route.js";
import { Empty, Fact, Loading, Problem, replayPath } from "../ui.js";
import { SessionHead } from "./Replay.js";

const ROW = 40;

/** Every line Claude Code wrote, in the order of the file, with nothing left out. */
export function Records({ id, params }: { id: string; params: URLSearchParams }): JSX.Element {
  const agent = params.get("agent");
  const replay = useApi<ReplayResponse>(replayPath(id, agent), true);
  const detail = useApi<SessionDetailResponse>(`sessions/${id}`, true).data;
  const file = replay.data?.file;
  const lines = useApi<LinesResponse>(file ? `next/lines/${file.id}` : null, true);
  const names = useMemo(() => new Map(detail?.agents.map((a) => [a.agentId, a.description ?? a.agentType ?? a.agentId])), [detail]);
  const files = replay.data?.files ?? [];
  return (
    <>
      <SessionHead id={id} agent={agent} records aside={file && <><Fact name="Lines">{exact(file.lines)}</Fact><Fact name="Size">{bytes(file.size)}</Fact></>} />
      {file && (
        <div className="filebar">
          {files.length > 1 && (
            <Choice
              label="Transcript" value={agent ?? ""} onChange={(a) => go(sessionUrl(id, { agent: a }, "/records"))}
              options={[{ value: "", name: "The session itself" }, ...files.filter((f) => f.agentId).map((f) => ({ value: f.agentId!, name: names.get(f.agentId!) ?? f.agentId!, note: "Agent" }))]}
            />
          )}
          <code>{file.path}</code>
        </div>
      )}
      {lines.data && file && lines.data.file.id === file.id ? <Lines key={file.id} data={lines.data} fresh={lines.fresh} asked={Number(params.get("line")) || null} />
        : replay.error || lines.error ? <Problem text={(replay.error ?? lines.error)!} retry={replay.error ? replay.retry : lines.retry} /> : <Loading what="the records" />}
    </>
  );
}

function Lines({ data, fresh, asked }: { data: LinesResponse; fresh: boolean; asked: number | null }): JSX.Element {
  const { refresh } = useApp();
  const [kindName, setKindName] = useKept("kind");
  const kind = data.kinds.includes(kindName) ? data.kinds.indexOf(kindName) : null;
  const setKind = (k: number | null): void => setKindName(k === null ? "" : data.kinds[k]!);
  const [q, setQ] = useKept("q");
  const [chosen, setChosen] = useState<number | null>(asked === null ? null : asked - 1);
  const found = useSearch(q, data.file.id, true);
  const searching = q.trim().length >= 2;
  const hits = useMemo(() => new Map(found.hits.map((h) => [h.n, h])), [found.hits]);
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);
  const [text, setText] = useState<Record<number, string>>({});
  /** The line this list itself put in the address, which is already in view. */
  const own = useRef<number | null | undefined>(undefined);

  const [every, setEvery] = useState(false);
  const counts = useMemo(() => {
    const n = data.kinds.map(() => 0);
    for (const k of data.kind) n[k]!++;
    return n;
  }, [data]);
  const rows = useMemo(() => {
    const out: number[] = [];
    data.kind.forEach((k, i) => (kind === null || k === kind) && (!searching || hits.has(data.n[i]!)) && out.push(i));
    return out;
  }, [data, kind, searching, hits]);

  const first = Math.max(0, Math.floor(top / ROW) - 6);
  const last = Math.min(rows.length, Math.ceil((top + height) / ROW) + 6);
  const seen = rows.slice(first, last);
  const need = seen.map((i) => data.n[i]!).filter((n) => text[n] === undefined).join(",");
  useEffect(() => {
    if (!need) return;
    const abort = new AbortController();
    const t = window.setTimeout(() => {
      fetch(`/api/next/summaries/${data.file.id}?n=${need}`, { signal: abort.signal })
        .then((r) => (r.ok ? (r.json() as Promise<Record<number, string>>) : {}))
        .then((more) => setText((old) => ({ ...old, ...more })))
        .catch(() => undefined); // the line itself still opens, and says what is wrong
    }, 60);
    return () => {
      window.clearTimeout(t);
      abort.abort();
    };
  }, [need, data.file.id]);

  useEffect(() => {
    const el = box.current!;
    const seenSize = new ResizeObserver(() => setHeight(el.clientHeight));
    seenSize.observe(el);
    return () => seenSize.disconnect();
  }, []);
  const show = (row: number, center = false): void => {
    const el = box.current!;
    const y = row * ROW;
    if (center) el.scrollTop = y - el.clientHeight / 2;
    else if (y < el.scrollTop) el.scrollTop = y;
    else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
  };
  const { params } = useRoute();
  const settled = (params.get("q") ?? "") === q && (params.get("kind") ?? "") === kindName;
  // Open at the line that was asked for, or at the newest one.
  useEffect(() => {
    if (own.current === asked) return;
    setChosen(asked === null ? null : asked - 1);
    const at = asked === null ? rows.length - 1 : rows.findIndex((i) => data.n[i] === asked - 1);
    if (at < 0) return;
    show(at, asked !== null);
    // Until the filters are the ones in the address and the server has answered, the rows can still change.
    if (fresh && settled) own.current = asked;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, fresh, settled, rows]);
  const choose = (n: number): void => {
    own.current = n + 1;
    setChosen(n);
    setParams({ line: n + 1 });
  };
  const step = (by: number): void => {
    const at = rows.findIndex((i) => data.n[i] === chosen);
    const to = Math.max(0, Math.min(rows.length - 1, at < 0 ? first : at + by));
    if (rows[to] === undefined) return;
    choose(data.n[rows[to]!]!);
    show(to);
  };

  return (
    <>
      <div className="filters">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the lines themselves" aria-label="Search this transcript" />
        <span className="mute" role="status">{searching ? found.error ?? (found.busy ? "Searching…" : `${plural(rows.length, "line")} found`) : `${exact(rows.length)} of ${exact(data.n.length)} lines, read at ${clock(refresh.at)}`}</span>
      </div>
      <div className="kinds" role="group" aria-label="Kind of line">
        <button aria-pressed={kind === null} onClick={() => setKind(null)}>All</button>
        {data.kinds.map((k, i) => ({ k, i })).sort((a, b) => counts[b.i]! - counts[a.i]!).filter((k, at) => every || at < 9 || k.i === kind).map(({ k, i }) => (
          <button key={k} aria-pressed={kind === i} onClick={() => setKind(kind === i ? null : i)}>{k}<span>{exact(counts[i]!)}</span></button>
        ))}
        {data.kinds.length > 10 && <button className="more" onClick={() => setEvery(!every)}>{every ? "Fewer kinds" : `All ${data.kinds.length} kinds`}</button>}
      </div>
      <div className={`records ${chosen === null ? "" : "split"}`}>
        <div
          className="recs" ref={box} tabIndex={0} role="listbox" aria-label="Lines" data-keys onScroll={(e) => setTop(e.currentTarget.scrollTop)}
          aria-activedescendant={chosen === null ? undefined : `line-${chosen}`}
          onKeyDown={(e) => {
            const by = { ArrowDown: 1, ArrowUp: -1, PageDown: 15, PageUp: -15 }[e.key];
            if (by === undefined) return;
            e.preventDefault();
            step(by);
          }}
        >
          <div style={{ height: rows.length * ROW }}>
            {seen.map((i, k) => {
              const n = data.n[i]!;
              const hit = searching ? hits.get(n) : undefined;
              return (
                <div key={n} id={`line-${n}`} role="option" aria-selected={chosen === n} className="rec" style={{ transform: `translateY(${(first + k) * ROW}px)` }} onClick={() => choose(n)}>
                  <span className="num mute">{n + 1}</span>
                  <span className="kind">{data.kinds[data.kind[i]!]}</span>
                  <span className="sum">{hit ? <>{hit.before}<mark>{hit.match}</mark>{hit.after}</> : (text[n] ?? "")}</span>
                  <span className="num mute when" title={data.ts[i] ? moment(data.ts[i]!) : "This line has no time"}>{data.ts[i] ? clock(data.ts[i]!) : ""}</span>
                </div>
              );
            })}
          </div>
          {!rows.length && !found.busy && !found.error && <Empty>No line matches.</Empty>}
        </div>
        {chosen !== null && (
          <section className="reader" aria-label={`Line ${chosen + 1}`}>
            <div className="boxhead">
              <h2>{`Line ${exact(chosen + 1)}`}</h2>
              <button className="btn" onClick={() => { own.current = null; setChosen(null); setParams({ line: null }); }}>Close</button>
            </div>
            <RawLine file={data.file.id} n={chosen} />
          </section>
        )}
      </div>
    </>
  );
}
