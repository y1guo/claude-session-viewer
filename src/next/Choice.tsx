import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { place, type Place } from "./place.js";

export interface Option { value: string; name: string; note?: string }
interface Open extends Place { options: Option[]; side: CSSProperties; width: number; row: number; over: number }

const CLOSING = 120;

/**
 * One of several, in place of a native select, whose opened list belongs to the system and looks
 * it. The list opens over the button with the chosen row where the button was. Focus stays on the
 * button and the keys are those of a select: arrows, Home, End, Enter, Space, Escape, and typing
 * the start of a name.
 */
export function Choice({ label, value, options: latest, onChange }: { label: string; value: string; options: Option[]; onChange: (value: string) => void }): JSX.Element {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [closing, setClosing] = useState(false);
  const [active, setActive] = useState(0);
  const typed = useRef({ text: "", at: 0 });
  // An open list stays as it was opened, also when a refresh brings other options.
  const options = open?.options ?? latest;
  const chosen = Math.max(0, options.findIndex((o) => o.value === value));
  const shown = open !== null && !closing;

  const show = (at = chosen): void => {
    const r = button.current!.getBoundingClientRect();
    const p = place(r, chosen, options.length, window.innerHeight);
    // Safari gives a pressed button no focus, and the keys are read there.
    button.current!.focus({ preventScroll: true });
    // From the left edge of the button, unless a narrow window has more room the other way.
    const screen = document.documentElement.clientWidth;
    const side: CSSProperties = screen - r.left >= 440 || r.left <= screen - r.right
      ? { left: r.left - 4, maxWidth: Math.min(440, screen - r.left - 4) }
      : { right: window.innerWidth - r.right - 4, maxWidth: Math.min(440, r.right - 4) };
    setOpen({ ...p, options, side, width: r.width, row: r.height, over: Math.max(0, Math.min(p.height - r.height, r.top - p.top)) });
    setClosing(false);
    setActive(at);
  };
  const close = (): void => setClosing(true);
  const choose = (i: number): void => {
    close();
    const o = options[i];
    if (o && o.value !== value) onChange(o.value);
  };

  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => { setOpen(null); setClosing(false); }, CLOSING);
    return () => clearTimeout(t);
  }, [closing]);
  useLayoutEffect(() => {
    if (open) list.current!.scrollTop = open.scroll;
  }, [open]);
  useEffect(() => {
    if (!shown) return;
    const events = ["scroll", "resize", "blur"] as const;
    events.forEach((e) => window.addEventListener(e, close));
    return () => events.forEach((e) => window.removeEventListener(e, close));
  }, [shown]);

  const move = (to: number): void => {
    const i = Math.max(0, Math.min(options.length - 1, to));
    if (!shown) return show();
    setActive(i);
    list.current!.querySelectorAll("[role=option]")[i]?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.metaKey || e.ctrlKey) return;
    const from = shown ? active : chosen;
    const to = { ArrowDown: from + 1, ArrowUp: from - 1, PageDown: from + 6, PageUp: from - 6, Home: 0, End: options.length - 1 }[e.key];
    const typing = e.key.length === 1 && (e.key !== " " || Date.now() - typed.current.at < 700);
    if (to !== undefined) move(to);
    else if (typing) {
      const t = typed.current;
      t.text = (Date.now() - t.at < 700 ? t.text : "") + e.key.toLowerCase();
      t.at = Date.now();
      // The same letter again goes to the next name that starts with it.
      const same = [...t.text].every((c) => c === t.text[0]);
      const start = same ? from + 1 : from;
      const order = options.map((_, i) => (start + i) % options.length);
      const hit = order.find((i) => options[i]!.name.toLowerCase().startsWith(same ? t.text[0]! : t.text));
      if (!shown) show(hit);
      else if (hit !== undefined) move(hit);
    } else if (e.key === "Enter" || e.key === " ") shown ? choose(active) : show();
    else if (e.key === "Escape" && shown) close();
    else if (e.key === "Tab" && shown) return choose(active);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <button
        ref={button} type="button" className="choice" role="combobox" aria-haspopup="listbox" aria-label={label}
        aria-expanded={shown} aria-controls={shown ? id : undefined} aria-activedescendant={shown ? `${id}-${active}` : undefined}
        onClick={() => (shown ? close() : show())} onKeyDown={onKeyDown}
      >
        {/* Every name takes part in the width, so that choosing another one moves nothing. */}
        <span className="names">
          <span>{options[chosen]?.name}</span>
          {options.map((o) => <i key={o.value} aria-hidden="true">{o.name}</i>)}
        </span>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 6.2 8 3.2l3 3M5 9.8l3 3 3-3" /></svg>
      </button>
      {open && createPortal(
        <div className={`choosing ${closing ? "closing" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={(e) => e.target === e.currentTarget && close()}>
          <div
            ref={list} id={id} role="listbox" aria-label={label} className="options"
            style={{ top: open.top, height: open.height, ...open.side, minWidth: open.width + 8, "--row": `${open.row}px`, "--above": `${open.over}px`, "--below": `${open.height - open.over - open.row}px` } as CSSProperties}
          >
            {options.map((o, i) => (
              <div key={o.value} id={`${id}-${i}`} role="option" aria-selected={i === chosen} className={i === active ? "on" : ""} onPointerMove={() => i !== active && setActive(i)} onClick={() => choose(i)}>
                <span>{o.name}</span>
                {o.note && <small>{o.note}</small>}
                <svg viewBox="0 0 16 16" aria-hidden="true">{i === chosen && <path d="m3.5 8.4 3 3 6-6.6" />}</svg>
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
