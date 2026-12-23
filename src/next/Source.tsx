import { useEffect, useRef, useState } from "react";
import type { Source } from "./data.js";
import { RawLine } from "./Raw.js";

/** Closing plays the same motion backwards, so the content stays until it has ended. */
export function useDialog(open: boolean): React.RefObject<HTMLDialogElement> {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (open && !d?.open) d?.showModal();
    if (!open && d?.open) d.close();
  }, [open]);
  return ref;
}

export function SourceDrawer({ source, onClose }: { source: Source | null; onClose: () => void }): JSX.Element {
  const ref = useDialog(source !== null);
  const [last, setLast] = useState<Source | null>(null);
  const [line, setLine] = useState<string | null>(null);
  if (source && source !== last) {
    setLast(source);
    const first = source.lines?.[0];
    setLine(first && !source.figures?.length ? `${first.file}/${first.n}` : null);
  }
  return (
    <dialog className="drawer" ref={ref} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label="Where this comes from">
      {last && (
        <>
          <header>
            <div>
              <p className="mute small">Where this comes from</p>
              <h2>{last.title}</h2>
            </div>
            <button className="btn" onClick={onClose}>Close</button>
          </header>
          <div className="body">
            {last.figures && (
              <ul className="figures">
                {last.figures.map((f) => (
                  <li key={f.name}><span className={`tag t-${f.tag.toLowerCase()}`}>{f.tag}</span><div><b>{f.name}</b><p>{f.how}</p></div></li>
                ))}
              </ul>
            )}
            {last.lines && last.lines.length > 0 && (
              <section>
                <h3>The lines it was read from</h3>
                <ul className="lines">
                  {last.lines.map((l) => {
                    const key = `${l.file}/${l.n}`;
                    return (
                      <li key={key}>
                        <button aria-expanded={line === key} onClick={() => setLine(line === key ? null : key)}><span className="mono mute">{l.n + 1}</span><span>{l.what}</span></button>
                        {line === key && <RawLine file={l.file} n={l.n} />}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
