import { useEffect, useMemo, useState } from "react";
import type { UiConfig } from "../shared/types.js";
import { fetchConfig, fetchSessions, fetchStatus, useIndexTick, useLoad } from "./api.js";
import { Detail } from "./Detail.js";
import { relative } from "./format.js";
import Insights from "./views/Insights.js";
import MapView from "./views/MapView.js";
import Palette from "./Palette.js";
import Sessions from "./views/Sessions.js";
import Timeline from "./views/Timeline.js";
import { isOpen } from "./tree.js";
import { Icon } from "./ui.js";
import { follow, toUrl, useUrl, VIEW_LABEL, VIEWS, type UrlState } from "./url.js";

const NO_CONFIG: UiConfig = { showCost: true, groupCounts: [] };
const FOLDERS_SHOWN = 10;

const THEMES = ["system", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => THEMES.find((t) => t === localStorage.getItem("theme")) ?? "system");
  useEffect(() => {
    document.documentElement.style.colorScheme = theme === "system" ? "light dark" : theme;
    localStorage.setItem("theme", theme);
  }, [theme]);
  return [theme, setTheme];
}

function Sidebar({ url, config, openCount, tick, onJump }: { url: UrlState; config: UiConfig; openCount: number; tick: number; onJump: () => void }): JSX.Element {
  const [all, setAll] = useState(false);
  const [theme, setTheme] = useTheme();
  const status = useLoad("status", fetchStatus, tick);
  const shown = all ? config.groupCounts : config.groupCounts.slice(0, FOLDERS_SHOWN);
  // The folder being filtered on stays visible even when it is far down the list.
  const chosen = config.groupCounts.find((g) => g.group === url.group);
  const folders = chosen && !shown.includes(chosen) ? [...shown, chosen] : shown;
  const link = (patch: Partial<UrlState>) => ({
    href: toUrl({ ...url, ...patch }),
    onClick: (e: React.MouseEvent): void => follow(e, patch),
  });
  return (
    <nav className="sidebar" aria-label="Main">
      <div className="brand">Session Viewer</div>
      <button className="jump" onClick={onJump}>
        <Icon name="search" size={14} />
        <span>Jump to</span>
        <kbd>{/Mac/.test(navigator.userAgent) ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <div className="nav">
        {VIEWS.map((view) => (
          <a key={view} {...link({ view })} aria-current={url.view === view ? "page" : undefined}>
            <Icon name={view} />
            <span>{VIEW_LABEL[view]}</span>
            {view === "sessions" && openCount > 0 && <span className="open-count" title={`${openCount} open now`}>{openCount}</span>}
          </a>
        ))}
      </div>
      <div className="nav folders">
        <h2>Folders</h2>
        <a {...link({ group: "" })} aria-current={!url.group || undefined}>
          <span>All folders</span>
        </a>
        {folders.map((g) => (
          <a key={g.group} {...link({ group: g.group })} aria-current={url.group === g.group || undefined} title={g.group}>
            <span>{g.group}</span>
            <small>{g.sessions}</small>
          </a>
        ))}
        {config.groupCounts.length > FOLDERS_SHOWN && (
          <button className="link" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${config.groupCounts.length}`}
          </button>
        )}
      </div>
      <footer>
        <label className="field">
          <span>Theme</span>
          <select value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
            {THEMES.map((t) => (
              <option key={t} value={t}>{t[0]!.toUpperCase() + t.slice(1)}</option>
            ))}
          </select>
        </label>
        {status.error ? (
          <p className="down">Viewer not responding</p>
        ) : (
          status.data && <p title={`${status.data.requests.toLocaleString()} API calls in ${status.data.indexedFiles.toLocaleString()} transcripts`}>Index updated {relative(status.data.lastIndexedAt)}</p>
        )}
      </footer>
    </nav>
  );
}

export default function App(): JSX.Element {
  const url = useUrl();
  const tick = useIndexTick();
  const loadedConfig = useLoad("config", fetchConfig, tick);
  const config = loadedConfig.data ?? NO_CONFIG;
  const live = useLoad("open", () => fetchSessions({ live: 1 }), tick).data;
  const open = useMemo(() => live?.sessions.filter(isOpen) ?? [], [live]);
  const [jumping, setJumping] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLElement && e.target.closest("input, select, textarea");
      if ((e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setJumping(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    document.title = `${url.group ? `${url.group} · ` : ""}${VIEW_LABEL[url.view]} · Session Viewer`;
  }, [url.view, url.group]);

  const props = { url, showCost: config.showCost, tick };
  return (
    <div className="app">
      <Sidebar url={url} config={config} openCount={open.length} tick={tick} onJump={() => setJumping(true)} />
      <main>
        {url.view === "sessions" && <Sessions {...props} open={open} />}
        {url.view === "map" && <MapView {...props} />}
        {url.view === "timeline" && <Timeline {...props} />}
        {url.view === "insights" && <Insights url={url} showCost={config.showCost} />}
      </main>
      {url.session && <Detail id={url.session} {...props} />}
      {jumping && <Palette config={config} onClose={() => setJumping(false)} />}
    </div>
  );
}
