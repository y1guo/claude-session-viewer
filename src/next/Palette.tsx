import { useEffect, useRef, useState } from "react";
import type { SearchHit } from "../shared/deep.js";
import { useApp } from "./data.js";
import { relative } from "./format.js";
import { go, sessionUrl, urlOf } from "./route.js";
import { useDialog } from "./Source.js";

export interface Search { hits: SearchHit[]; busy: boolean; error: string | null }
const NONE: Search = { hits: [], busy: false, error: null };

/** Search the transcripts themselves; hits appear as they are found. */
export function useSearch(q: string, file: number | null, on: boolean): Search {
  const [state, setState] = useState<Search>(NONE);
  useEffect(() => {
    const query = q.trim();
    if (!on || query.length < 2) {
      setState(NONE);
      return;
    }
    const abort = new AbortController();
    setState((s) => ({ ...s, busy: true, error: null }));
    const timer = window.setTimeout(() => {
      const hits: SearchHit[] = [];
      void (async () => {
        const res = await fetch(`/api/next/search?q=${encodeURIComponent(query)}${file ? `&file=${file}` : ""}`, { signal: abort.signal });
        if (!res.ok) throw new Error(((await res.json()) as { error: string }).error);
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
        for (let rest = "", r = await reader.read(); !r.done; r = await reader.read()) {
          const lines = (rest + r.value).split("\n");
          rest = lines.pop()!;
          for (const l of lines) {
            if (!l) continue;
            const more = JSON.parse(l) as SearchHit[] | { error: string };
            if (!Array.isArray(more)) throw new Error(more.error);
            hits.push(...more);
          }
          if (!abort.signal.aborted) setState({ hits: [...hits], busy: true, error: null });
        }
        if (!abort.signal.aborted) setState({ hits, busy: false, error: null });
      })().catch((err: unknown) => !abort.signal.aborted && setState({ hits, busy: false, error: `The search did not finish. ${err instanceof Error ? err.message : ""}` }));
    }, 180);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [q, file, on]);
  return state;
}

const PAGES: [string, string, string][] = [["Now", "", "What is open and what happened today"], ["Sessions", "sessions", "Every session"], ["Map", "map", "Which session started which"], ["Spend", "spend", "What the money went to"], ["Overhead", "setup", "What every call carries"], ["Settings", "settings", "Style, light or dark, refresh and interpretations"], ["Guide", "guide", "What the words, colors and drawings mean"]];

export function Palette({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element {
  const { sessions, byId } = useApp();
  const ref = useDialog(open);
  const list = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const found = useSearch(q, null, open);
  useEffect(() => {
    if (open) setQ("");
  }, [open]);
  useEffect(() => setAt(0), [q]);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (s: string): boolean => words.every((w) => s.toLowerCase().includes(w));
  const pages = PAGES.filter(([name, , what]) => has(`${name} ${what}`)).map(([name, path, what]) => ({ key: `p${path}`, group: "Pages", url: urlOf(path), main: <b>{name}</b>, side: what }));
  const named = sessions.filter((s) => has(`${s.title} ${s.projectGroup} ${s.sessionId}`)).slice(0, words.length ? 8 : 6)
    .map((s) => ({ key: s.sessionId, group: words.length ? "Sessions" : "Recent sessions", url: sessionUrl(s.sessionId), main: <b>{s.title}</b>, side: relative(s.lastActivityAt) }));
  const records = found.hits.slice(0, 60).map((h) => ({
    key: `${h.file}/${h.n}`, group: "In the transcripts", url: sessionUrl(h.sessionId, { agent: h.agentId, line: h.n + 1 }, "/records"),
    main: <span className="hit"><span className="mono">{h.before}<mark>{h.match}</mark>{h.after}</span><small>{byId.get(h.sessionId)?.title ?? h.sessionId}{h.agentId ? ", in an agent" : ""}</small></span>, side: h.ts ? relative(h.ts) : "",
  }));
  const items = words.length ? [...named, ...pages, ...records] : [...pages, ...named];
  const pick = (i: number): void => {
    const item = items[i];
    if (!item) return;
    onClose();
    go(item.url);
  };
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  return (
    <dialog className="palette" ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label="Find anything">
      <input
        value={q} onChange={(e) => setQ(e.target.value)} placeholder="A session, a page, or words from any conversation" aria-label="Find" autoFocus
        role="combobox" aria-expanded="true" aria-controls="found" aria-activedescendant={items[at] ? `found-${at}` : undefined}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setAt((v) => Math.max(0, Math.min(items.length - 1, v + (e.key === "ArrowDown" ? 1 : -1))));
          } else if (e.key === "Enter") pick(at);
        }}
      />
      <div className="hits" id="found" role="listbox" ref={list}>
        {items.map((item, i) => (
          <div key={item.key} role="presentation">
            {items[i - 1]?.group !== item.group && <p className="group" role="presentation">{item.group}</p>}
            <button id={`found-${i}`} role="option" aria-selected={i === at} tabIndex={-1} onPointerMove={() => at !== i && setAt(i)} onClick={() => pick(i)}>
              <span>{item.main}</span><span className="mute small">{item.side}</span>
            </button>
          </div>
        ))}
        {words.length > 0 && (found.busy ? <p className="group" role="status">Searching every transcript…</p> : found.error ? <p className="group" role="alert">{found.error}</p> : !items.length && <p className="group" role="status">{q.trim().length < 2 ? "Type one more letter to search the transcripts." : "No name, message or tool result contains that."}</p>)}
      </div>
    </dialog>
  );
}
