import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { hasWords, wordsOf } from "./format.js";
import { place, placeField } from "./place.js";

/** `also` is a longer name, which is searched as well and shown as a tooltip. */
export interface Option { value: string; name: string; note?: string; also?: string }
interface Open { options: Option[]; box: CSSProperties; field: boolean; up: boolean; scroll: number | null }

const CLOSING = 120;
const WIDE = 440;
/** The least width of a list with a field. */
const FIELD = 260;
/** A list with more rows than this gets a field to search it. */
export const SHORT = 8;

/** The options that have every word, wherever it stands. */
export function search(options: Option[], text: string): Option[] {
  const words = wordsOf(text);
  return words.length ? options.filter((o) => hasWords(`${o.name} ${o.also ?? ""}`, words)) : options;
}

function Marked({ text, words }: { text: string; words: string[] }): JSX.Element {
  const w = words.find((x) => text.toLowerCase().includes(x));
  const at = w ? text.toLowerCase().indexOf(w) : -1;
  return at < 0 ? <>{text}</> : <>{text.slice(0, at)}<mark>{text.slice(at, at + w!.length)}</mark>{text.slice(at + w!.length)}</>;
}

/**
 * A button that opens a list, in place of a native select, whose opened list belongs to the system
 * and looks it. A short list opens over the button with the chosen row where the button was. The
 * focus stays on the button and the keys are those of a select: arrows, Home, End, Enter, Space,
 * Escape, and typing the start of a name. A long list turns the button into a field that searches
 * it. With `many`, a press on a row turns it on or off and the list stays open.
 */
function Opener({ label, className = "", options: latest, picked, many = false, tip, onPick, children }: {
  label: string; className?: string; options: () => Option[]; picked: string[]; many?: boolean; tip?: string; onPick: (value: string) => void; children: ReactNode;
}): JSX.Element {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [closing, setClosing] = useState(false);
  const [active, setActive] = useState(0);
  const [q, setQ] = useState("");
  const typed = useRef({ text: "", at: 0 });
  // An open list stays as it was opened, also when a refresh brings other options.
  const options = useMemo(() => search(open?.options ?? [], q), [open, q]);
  const words = wordsOf(q);
  const shown = open !== null && !closing;

  const show = (text = ""): void => {
    const all = latest();
    const chosen = Math.max(0, all.findIndex((o) => picked.includes(o.value)));
    const r = button.current!.getBoundingClientRect();
    // Safari gives a pressed button no focus, and the keys are read there.
    button.current!.focus({ preventScroll: true });
    const searched = all.length > SHORT;
    const screen = document.documentElement.clientWidth;
    // From the left edge of the button, or its right edge where a narrow window has more room that
    // way, or over the whole window where a field fits neither way.
    const box: CSSProperties = screen - r.left >= WIDE || r.left <= screen - r.right ? { left: r.left - 4, maxWidth: Math.min(WIDE, screen - r.left - 4) }
      : searched && r.right < FIELD + 12 ? { left: 8, maxWidth: screen - 16 }
        : { right: window.innerWidth - r.right - 4, maxWidth: Math.min(WIDE, r.right - 4) };
    let [over, height, up] = [0, 0, false];
    let scroll: number | null = null;
    if (searched) {
      ({ up, height } = placeField(r, all.length, window.innerHeight));
      if (up) box.bottom = window.innerHeight - r.bottom - 4;
      else box.top = r.top - 4;
      box.maxHeight = height;
      over = up ? height - r.height : 0;
    } else {
      const p = place(r, chosen, all.length, window.innerHeight);
      ({ height, scroll } = p);
      Object.assign(box, { top: p.top, height });
      over = Math.max(0, Math.min(height - r.height, r.top - p.top));
    }
    Object.assign(box, { minWidth: Math.max(r.width + 8, searched ? FIELD : 0), "--row": `${r.height}px`, "--above": `${over}px`, "--below": `${height - over - r.height}px` });
    setOpen({ options: all, box, field: searched, up, scroll });
    setQ(searched ? text : "");
    setClosing(false);
    const start = text && !searched ? all.findIndex((o) => o.name.toLowerCase().startsWith(text)) : -1;
    setActive(text && searched ? 0 : start < 0 ? chosen : start);
  };
  const close = (): void => {
    setClosing(true);
    if (open?.field) button.current?.focus({ preventScroll: true });
  };
  const choose = (i: number): void => {
    const o = options[i];
    if (!o) return;
    if (many) field.current?.select();
    else close();
    onPick(o.value);
  };

  useEffect(() => {
    if (!closing) return;
    const t = setTimeout(() => { setOpen(null); setClosing(false); }, CLOSING);
    return () => clearTimeout(t);
  }, [closing]);
  useLayoutEffect(() => {
    if (!open) return;
    if (open.scroll !== null) list.current!.scrollTop = open.scroll;
    else list.current!.querySelectorAll("[role=option]")[active]?.scrollIntoView({ block: "center" });
    // The width stays while the rows change under a search.
    box.current!.style.width = `${box.current!.offsetWidth}px`;
    field.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!shown) return;
    // The keyboard of a phone changes only the height.
    const width = window.innerWidth;
    const resized = (): void => { if (!open.field || window.innerWidth !== width) close(); };
    window.addEventListener("scroll", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", resized);
    return () => {
      window.removeEventListener("scroll", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", resized);
    };
  }, [shown]);

  const move = (to: number): void => {
    const i = Math.max(0, Math.min(options.length - 1, to));
    setActive(i);
    list.current!.querySelectorAll("[role=option]")[i]?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return;
    const inField = e.target === field.current;
    const to = { ArrowDown: active + 1, ArrowUp: active - 1, PageDown: active + 6, PageUp: active - 6, ...(inField ? {} : { Home: 0, End: options.length - 1 }) }[e.key];
    const letter = e.key.length === 1 && !e.altKey;
    if (!shown) {
      if (to !== undefined || e.key === "Enter" || e.key === " ") show();
      else if (letter) {
        typed.current = { text: e.key.toLowerCase(), at: Date.now() };
        show(e.key.toLowerCase());
      } else return;
    } else if (to !== undefined) move(to);
    else if (e.key === "Enter" || (e.key === " " && !inField && Date.now() - typed.current.at >= 700)) choose(active);
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") {
      if (many || !options[active]) close();
      else choose(active);
      if (!inField) return;
    } else if (letter && !inField) {
      const t = typed.current;
      t.text = (Date.now() - t.at < 700 ? t.text : "") + e.key.toLowerCase();
      t.at = Date.now();
      // The same letter again goes to the next name that starts with it.
      const same = [...t.text].every((c) => c === t.text[0]);
      const start = same ? active + 1 : active;
      const hit = options.map((_, i) => (start + i) % options.length).find((i) => options[i]!.name.toLowerCase().startsWith(same ? t.text[0]! : t.text));
      if (hit !== undefined) move(hit);
    } else {
      // What is typed belongs to the field alone.
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };
  const listed = { "aria-controls": shown ? id : undefined, "aria-activedescendant": shown && options[active] ? `${id}-${active}` : undefined };

  return (
    <>
      <button
        ref={button} type="button" className={`choice ${className}`} role="combobox" aria-haspopup="listbox" aria-label={label} data-tip={shown ? undefined : tip}
        aria-expanded={shown} {...listed} onClick={() => (shown ? close() : show())} onKeyDown={onKeyDown}
      >
        {children}
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 6.2 8 3.2l3 3M5 9.8l3 3 3-3" /></svg>
      </button>
      {open && createPortal(
        <div className={`choosing ${closing ? "closing" : ""}`} onMouseDown={(e) => e.target !== field.current && e.preventDefault()} onClick={(e) => e.target === e.currentTarget && close()}>
          <div ref={box} className={`options ${open.field ? "searched" : ""} ${open.up ? "up" : ""}`} style={open.box}>
            {open.field && (
              <input
                ref={field} type="search" value={q} placeholder="Search" aria-label={`Search: ${label}`} role="combobox" aria-expanded="true" aria-autocomplete="list" autoComplete="off" spellCheck={false} {...listed}
                onKeyDown={onKeyDown}
                onChange={(e) => {
                  setQ(e.target.value);
                  setActive(0);
                  list.current!.scrollTop = 0;
                }}
              />
            )}
            <div ref={list} id={id} role="listbox" aria-label={label} aria-multiselectable={many || undefined} className="rows">
              {options.map((o, i) => (
                <div key={o.value} id={`${id}-${i}`} role="option" aria-selected={picked.includes(o.value)} className={i === active ? "on" : ""} data-tip={o.also} onPointerMove={() => i !== active && setActive(i)} onClick={() => choose(i)}>
                  <span><Marked text={o.name} words={words} /></span>
                  {o.note && <small>{o.note}</small>}
                  <svg viewBox="0 0 16 16" aria-hidden="true">{picked.includes(o.value) && <path d="m3.5 8.4 3 3 6-6.6" />}</svg>
                </div>
              ))}
            </div>
            {!options.length && <p className="none" role="status">Nothing has that name.</p>}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** One of several. */
export function Choice({ label, value, options, onChange }: { label: string; value: string; options: Option[]; onChange: (value: string) => void }): JSX.Element {
  const known = options.some((o) => o.value === value) ? value : options[0]?.value ?? "";
  return (
    <Opener label={label} options={() => options} picked={[known]} onPick={(v) => v !== value && onChange(v)}>
      {/* Every name takes part in the width, so that choosing another one moves nothing. */}
      <span className="names">
        <span>{options.find((o) => o.value === known)?.name}</span>
        {options.map((o) => <i key={o.value} aria-hidden="true">{o.name}</i>)}
      </span>
    </Opener>
  );
}

/** Any number of several. None chosen means that it does not matter. The options are made when the list opens. */
export function Choices({ label, tip, value, name, full = name, options, onChange }: { label: string; tip?: string; value: string[]; name: (value: string) => string; full?: (value: string) => string; options: () => Option[]; onChange: (value: string[]) => void }): JSX.Element {
  return (
    <Opener
      label={value.length ? `${label}: ${value.map(name).join(", ")}` : label} tip={value.length ? value.map(full).join("\n") : tip} className={value.length ? "filled" : ""} many picked={value}
      options={() => options().sort((a, b) => Number(value.includes(b.value)) - Number(value.includes(a.value)))}
      onPick={(v) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v])}
    >
      <span className="picked">{label}{value.length > 0 && <b>{name(value[0]!)}</b>}</span>
      {value.length > 1 && <small>{`+${value.length - 1}`}</small>}
    </Opener>
  );
}
