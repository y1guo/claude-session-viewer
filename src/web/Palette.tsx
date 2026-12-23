import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionRow, UiConfig } from "../shared/types.js";
import { fetchSessions, useLoad } from "./api.js";
import { plural, relative } from "./format.js";
import { Icon, Status, type IconName } from "./ui.js";
import { navigate, VIEW_LABEL, VIEWS, type UrlState } from "./url.js";

interface Entry {
  key: string;
  label: string;
  note: string;
  icon: IconName;
  row?: SessionRow;
  go: Partial<UrlState>;
}

/** ⌘K: find a session by anything the index knows about it, or go to a folder or a view. */
export default function Palette({ config, onClose }: { config: UiConfig; onClose: () => void }): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(text.trim()), 120);
    return () => window.clearTimeout(timer);
  }, [text]);
  const { data, error, stale } = useLoad(`palette|${q}`, () => fetchSessions({ q, limit: 8 }));

  const entries = useMemo<Entry[]>(() => {
    const has = (s: string): boolean => s.toLowerCase().includes(q.toLowerCase());
    const found = (data?.sessions ?? []).map((row): Entry => ({
      key: row.sessionId, label: row.title ?? row.sessionId, note: `${row.projectGroup} · ${relative(row.lastActivityAt)}`, icon: "sessions", row, go: { session: row.sessionId },
    }));
    if (!q) return found;
    const views = VIEWS.filter((v) => has(VIEW_LABEL[v])).map((view): Entry => ({ key: view, label: VIEW_LABEL[view], note: "View", icon: view, go: { view, session: "" } }));
    const folders = config.groupCounts.filter((g) => has(g.group)).slice(0, 4).map((g): Entry => ({
      key: `g:${g.group}`, label: g.group, note: plural(g.sessions, "session"), icon: "folder", go: { group: g.group, session: "", q: "" },
    }));
    return [...views, ...folders, ...found];
  }, [data, q, config]);
  const active = Math.min(at, entries.length - 1);

  useEffect(() => {
    // Braces matter: newer Chrome returns a promise here, which React would call as a cleanup.
    document.getElementById(`p-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (e: Entry): void => {
    dialog.current?.close(); // gives focus back, then unmounts through onClose
    navigate(e.go);
  };
  // Enter can come before the results for what was typed; wait, or it opens an older match.
  const [entered, setEntered] = useState(false);
  const settled = text.trim() === q && !stale;
  useEffect(() => {
    if (!entered || !settled) return;
    setEntered(false);
    if (entries[active]) choose(entries[active]);
  });
  const onKeyDown = (e: React.KeyboardEvent): void => {
    // Enter also confirms a word in an input method editor.
    if (e.nativeEvent.isComposing) return;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step && entries.length) {
      e.preventDefault();
      setAt((active + step + entries.length) % entries.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      setEntered(true);
    }
  };

  return (
    <dialog ref={dialog} className="palette" aria-label="Jump to" onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current.close()}>
      <div className="palette-body" onKeyDown={onKeyDown}>
        <label className="palette-input">
          <Icon name="search" />
          <input autoFocus value={text} placeholder="Jump to a session, folder or view" aria-label="Jump to" role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={entries[active] ? `p-${active}` : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setAt(0);
              setEntered(false);
            }}
          />
        </label>
        <ul id="palette-list" role="listbox">
          {entries.map((e, i) => (
            <li key={e.key} id={`p-${i}`} role="option" aria-selected={i === active} onMouseMove={() => setAt(i)} onClick={() => choose(e)}>
              {e.row && e.row.live !== "ended" ? <Status live={e.row.live} /> : <Icon name={e.icon} size={14} />}
              <span className="palette-label">{e.label}</span>
              <span className="muted">{e.note}</span>
            </li>
          ))}
          {entries.length === 0 && <li className="muted palette-none">{error ?? (data ? "Nothing matches" : "Loading")}</li>}
        </ul>
      </div>
    </dialog>
  );
}
