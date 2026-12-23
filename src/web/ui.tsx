import { useContext, useState, type ReactNode } from "react";
import type { LiveStatus, SessionRow } from "../shared/types.js";
import { REFRESH_EVERY, RefreshContext } from "./api.js";
import { clock, tokens } from "./format.js";
import type { Choices } from "./tree.js";
import { navigate } from "./url.js";

const ICONS = {
  sessions: "M3 4.5h10M3 8h10M3 11.5h6",
  map: "M2.5 5.5h3v3h-3zM10.5 2.5h3v3h-3zM10.5 10.5h3v3h-3zM5.5 7H8M8 4v8M8 4h2.5M8 12h2.5",
  timeline: "M2.5 4h6M5.5 8h8M3.5 12h5",
  insights: "M3.5 13V9M8 13V3M12.5 13V6.5",
  refresh: "M13 8a5 5 0 1 1-1.5-3.6L13 6M13 2.5V6H9.5",
  search: "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5l3 3",
  chevron: "M6 4l4 4-4 4",
  close: "M4 4l8 8M12 4l-8 8",
  expand: "M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9",
  copy: "M5.5 5.5v-3h8v8h-3M2.5 5.5h8v8h-8z",
  check: "M3 8.5l3.2 3.2L13 5",
  folder: "M2 4.5V12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8L6.5 3.5H3a1 1 0 0 0-1 1z",
  cloud: "M4.8 12.5a2.8 2.8 0 0 1-.3-5.6 3.7 3.7 0 0 1 7.2.8 2.4 2.4 0 0 1-.2 4.8z",
  agents: "M8 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 13.5a5 5 0 0 1 10 0",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }): JSX.Element {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

export const STATUS_LABEL: Record<LiveStatus, string> = {
  busy: "Working",
  idle: "Waiting for you",
  running: "Running unattended",
  recent: "Active in the last 5 minutes",
  ended: "Ended",
};

/** Nothing is drawn for an ended session: most are, and a dot on every row says nothing. */
export function Status({ live, label = false }: { live: LiveStatus; label?: boolean }): JSX.Element | null {
  if (live === "ended") return label ? <span className="muted">Ended</span> : null;
  return (
    <span className={`status status-${live}`} title={STATUS_LABEL[live]}>
      <i role="img" aria-label={label ? undefined : STATUS_LABEL[live]} />
      {label && STATUS_LABEL[live]}
    </span>
  );
}

const HIGH_CONTEXT = 80;

export function Context({ peak, limit }: { peak: number; limit: number }): JSX.Element {
  const pct = Math.min(100, Math.round((peak / limit) * 100));
  return (
    <span className={`context${pct >= HIGH_CONTEXT ? " high" : ""}`} title={`Peak ${tokens(peak)} of a ${tokens(limit)} window`}>
      <i>
        <b style={{ width: `${pct}%` }} />
      </i>
      <span>{pct}%</span>
    </span>
  );
}

const DAY = 86_400_000;
const RANGE_MS: Record<string, number | null> = { "6h": DAY / 4, "24h": DAY, "3d": 3 * DAY, "7d": 7 * DAY, "30d": 30 * DAY, "90d": 90 * DAY, All: null };

/** The shared range when this view offers it, else the view's own default. */
export function pickRange<T extends string>(options: readonly T[], wanted: string, fallback: T): T {
  return options.find((o) => o === wanted) ?? fallback;
}

export function rangeStart(range: string): number | null {
  const ms = RANGE_MS[range];
  return ms ? Date.now() - ms : null;
}

export function RangePicker<T extends string>({ options, value }: { options: readonly T[]; value: T }): JSX.Element {
  return (
    <div className="segmented" role="group" aria-label="Time range">
      {options.map((range) => (
        <button key={range} aria-pressed={range === value} onClick={() => navigate({ range })}>
          {range}
        </button>
      ))}
    </div>
  );
}

/** Refresh by hand, or pick how often the page does it. The dot says there is something new. */
function RefreshControl(): JSX.Element | null {
  const refresh = useContext(RefreshContext);
  if (!refresh) return null;
  const { tick, now, at, pending, failed, down, every, setEvery } = refresh;
  const news = pending ? "New activity. " : "";
  return (
    <>
    {/* Always there, so a screen reader announces the change. */}
    <span className="down" role="status">{down ? "Viewer not responding" : failed ? "Refresh failed" : ""}</span>
    <div className="refresh">
      <button onClick={now} aria-label={`${news}Refresh`} title={`${news}Last refreshed at ${clock(at)}`}>
        <Icon key={tick} name="refresh" size={15} />
        {pending && <i />}
      </button>
      <select aria-label="Auto refresh" title="Auto refresh" value={every} onChange={(e) => setEvery(Number(e.target.value))}>
        {REFRESH_EVERY.map((s) => (
          <option key={s} value={s}>{s === 0 ? "Auto off" : s < 60 ? `Every ${s}s` : `Every ${s / 60}m`}</option>
        ))}
      </select>
    </div>
    </>
  );
}

export function Page({ title, note, tools, children }: { title: string; note?: ReactNode; tools?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          <p>{note}</p>
        </div>
        <div className="tools">
          {tools}
          <RefreshControl />
        </div>
      </header>
      {children}
    </>
  );
}

export function Failed({ message, retry }: { message: string; retry: () => void }): JSX.Element {
  return (
    <div className="empty" role="alert">
      <strong>Could not load this</strong>
      <p>{message}</p>
      <button className="button" onClick={retry}>
        Try again
      </button>
    </div>
  );
}

export function Skeleton(): JSX.Element {
  return (
    <div className="skeleton" role="status">
      <span className="sr">Loading</span>
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} style={{ width: `${72 - ((i * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

/** Where a session came from, as far as its transcript says. */
export function originOf(r: SessionRow): string {
  if (r.parentId) return "Started by another session";
  if (r.coordinatorId) return `Started by the coordinator of ${r.project?.name ?? "a project"}`;
  if (r.entrypoint?.startsWith("sdk")) return "Started by a program. Its transcript does not record which one.";
  if (r.entrypoint === "claude-desktop") return "Opened in the Claude desktop app";
  if (r.entrypoint === "cli") return "Opened in a terminal";
  return r.entrypoint ? `Opened in ${r.entrypoint}` : "Origin not recorded";
}

/** Which branches the reader opened or closed. Kept as choices, since a default can change. */
export function useChoices(): [Choices, (id: string, open: boolean) => void] {
  const [choices, setChoices] = useState<Choices>(new Map());
  const choose = (id: string, open: boolean): void => setChoices((prev) => new Map(prev).set(id, open));
  return [choices, choose];
}

/** Asks the map to bring the selected session into view again. */
export const SHOW_IN_MAP = "showinmap";

/** The key press belongs to a text field, or to an input method editor. */
export const isTyping = (e: KeyboardEvent): boolean =>
  e.isComposing || (e.target instanceof HTMLElement && e.target.closest("input:not([type=checkbox]), textarea") !== null);

/** Move focus between the `selector` elements inside `e.currentTarget` with the arrow keys. */
export function walk(e: React.KeyboardEvent, selector: string, back: string[], ahead: string[]): void {
  // With a modifier these are the browser's own shortcuts, such as Back.
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const step = ahead.includes(e.key) ? 1 : back.includes(e.key) ? -1 : 0;
  if (!step) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement | SVGElement>(selector)];
  const at = all.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  all[at + step]?.focus();
}
