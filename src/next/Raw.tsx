import { useEffect, useMemo, useState } from "react";
import { bytes } from "./format.js";
import { Problem, Segments } from "./ui.js";

/** Longer lines are cut on screen until someone asks for all of it. */
const SHOW = 120_000;
/** Beyond this, coloring takes the browser longer than reading does. */
const COLOR = 2_000_000;

/** JSON with keys, strings and other values told apart. */
function Colored({ text }: { text: string }): JSX.Element {
  const parts = useMemo(() => {
    const out: JSX.Element[] = [];
    const token = /("[^"\\]*(?:\\.[^"\\]*)*"?)(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
    let last = 0;
    for (let m = token.exec(text); m; m = token.exec(text)) {
      if (m.index > last) out.push(<span key={last}>{text.slice(last, m.index)}</span>);
      out.push(<span key={m.index} className={m[2] ? "j-key" : m[1] ? "j-str" : "j-val"}>{m[0]}</span>);
      last = m.index + m[0].length;
    }
    out.push(<span key="end">{text.slice(last)}</span>);
    return out;
  }, [text]);
  return <>{parts}</>;
}

/** One line of a transcript, exactly as it is in the file. */
export function RawLine({ file, n }: { file: number; n: number }): JSX.Element {
  const [state, setState] = useState<{ at: string; text: string | null; error: string | null }>({ at: "", text: null, error: null });
  const [mode, setMode] = useState<"pretty" | "raw">("pretty");
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const at = `${file}/${n}`;
  useEffect(() => {
    const abort = new AbortController();
    setAll(false);
    fetch(`/api/next/raw/${at}`, { signal: abort.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(((await r.json()) as { error: string }).error);
        setState({ at, text: await r.text(), error: null });
      })
      .catch((e: unknown) => !abort.signal.aborted && setState({ at, text: null, error: e instanceof Error ? e.message : String(e) }));
    return () => abort.abort();
  }, [at]);

  const text = state.text ?? "";
  const pretty = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }, [text]);
  if (state.error) return <Problem text={state.error} />;
  if (state.text === null) return <pre className="raw" aria-busy="true" />;
  const full = mode === "pretty" ? pretty : text;
  const shown = all ? full : full.slice(0, SHOW);
  return (
    <div className="rawline">
      <div className="rawbar">
        <Segments label="How to show the line" value={mode} options={[["pretty", "Indented"], ["raw", "As written"]]} onChange={setMode} />
        <span className="mute small">{bytes(new Blob([text]).size)}</span>
        <button className="btn" onClick={() => void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); })}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre className="raw" tabIndex={0} aria-label={`Line ${n + 1}`}>{mode === "pretty" && shown.length <= COLOR ? <Colored text={shown} /> : shown}</pre>
      {shown.length < full.length && <button className="btn" onClick={() => setAll(true)}>{`Show the remaining ${bytes(full.length - shown.length)}`}</button>}
    </div>
  );
}
