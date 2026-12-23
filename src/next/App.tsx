import { Component, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { DeepStatus } from "../shared/deep.js";
import type { SessionsResponse, UiConfig } from "../shared/types.js";
import { Choice } from "./Choice.js";
import { get, REFRESH_EVERY, useRefresh } from "../web/api.js";
import { classicUrl } from "../web/versions.js";
import { AppContext, useAnswer, type Source } from "./data.js";
import { clock, exact } from "./format.js";
import { Palette } from "./Palette.js";
import { animate, urlOf, useRoute, type View } from "./route.js";
import { SourceDrawer } from "./Source.js";
import { linkTo, Loading, Problem, Toggle } from "./ui.js";
import { MapView } from "./views/MapView.js";
import { Now } from "./views/Now.js";
import { Records } from "./views/Records.js";
import { Replay } from "./views/Replay.js";
import { Sessions } from "./views/Sessions.js";
import { Setup } from "./views/Setup.js";
import { Spend } from "./views/Spend.js";

const NAV: { view: View; path: string; name: string; icon: JSX.Element }[] = [
  { view: "now", path: "", name: "Now", icon: <path d="M1.5 9h3.2l2-5.5 3.6 11 2.2-5.5h4" /> },
  { view: "sessions", path: "sessions", name: "Sessions", icon: <path d="M2 14.5V11l4-3 3 2 3-6.5 4 3v8z" /> },
  { view: "map", path: "map", name: "Map", icon: <><circle cx="3.5" cy="9" r="2" /><circle cx="14.5" cy="4" r="2" /><circle cx="14.5" cy="14" r="2" /><path d="M5.5 9c4 0 3-5 7-5M5.500 9c4 0 3 5 7 5" /></> },
  { view: "spend", path: "spend", name: "Spend", icon: <path d="M2 5h14M2 9h9M2 13h5" /> },
  { view: "setup", path: "setup", name: "Setup", icon: <><path d="M2 5.500h7M13 5.500h3M2 12.500h3M9 12.500h7" /><circle cx="11" cy="5.500" r="2" /><circle cx="7" cy="12.500" r="2" /></> },
];

/** How far the first reading of the transcripts is, and whether it goes on. Asked again with each refresh. */
function useStatus(tick: number): DeepStatus | null {
  const [status, setStatus] = useState<DeepStatus | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    let gone = false;
    const ask = (): void => {
      get<DeepStatus>("next/status")
        .then((s) => {
          if (gone) return;
          setStatus(s);
          if (!s.ready || s.stopped) timer = window.setTimeout(ask, s.stopped ? 3_000 : 400);
        })
        .catch(() => (timer = window.setTimeout(ask, 1500)));
    };
    ask();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [tick]);
  return status;
}

/** Keeps a mistake on one page from taking the others with it. */
class Boundary extends Component<{ of: unknown; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }
  componentDidUpdate(before: { of: unknown }): void {
    if (this.state.error && before.of !== this.props.of) this.setState({ error: null });
  }
  render(): ReactNode {
    return this.state.error ? <Problem text={`This part could not be drawn: ${this.state.error.message}`} retry={() => this.setState({ error: null })} /> : this.props.children;
  }
}

const THEMES = [
  { theme: "light", name: "Light", icon: <><circle cx="9" cy="9" r="3" /><path d="M9 1.500v1.600M9 14.900v1.600M1.500 9h1.600M14.900 9h1.600M3.700 3.700l1.100 1.100M13.200 13.200l1.100 1.100M3.700 14.300l1.100-1.100M13.200 4.800l1.100-1.100" /></> },
  { theme: "system", name: "Same as the system", icon: <><circle cx="9" cy="9" r="6.200" /><path d="M9 2.800a6.200 6.200 0 0 1 0 12.400z" fill="currentColor" /></> },
  { theme: "dark", name: "Dark", icon: <path d="M15 10.600A6.400 6.400 0 1 1 7.400 3a5.100 5.100 0 0 0 7.600 7.600z" /> },
] as const;
type Theme = (typeof THEMES)[number]["theme"];

/** All three choices in sight, with a marker that slides to the one in use. */
function ThemePicker(): JSX.Element {
  const [theme, setTheme] = useState<Theme>(() => THEMES.find((t) => t.theme === localStorage.getItem("theme"))?.theme ?? "system");
  const choose = (next: Theme): void => {
    localStorage.setItem("theme", next);
    animate(() => {
      if (next === "system") delete document.documentElement.dataset["theme"];
      else document.documentElement.dataset["theme"] = next;
      setTheme(next);
    });
  };
  return (
    <fieldset className="theme" style={{ "--at": THEMES.findIndex((t) => t.theme === theme) } as CSSProperties}>
      <legend className="vh">Theme</legend>
      <span aria-hidden="true">Theme</span>
      <div>
        {THEMES.map((t) => (
          <label key={t.theme} title={t.name}>
            <input type="radio" name="theme" className="vh" checked={t.theme === theme} onChange={() => choose(t.theme)} aria-label={t.name} />
            <svg viewBox="0 0 18 18" aria-hidden="true">{t.icon}</svg>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default function App(): JSX.Element {
  const route = useRoute();
  const refresh = useRefresh(`${route.view}/${route.id ?? ""}`);
  const status = useStatus(refresh.tick);
  const list = useAnswer<SessionsResponse>("sessions?limit=10000", refresh.tick, true);
  const config = useAnswer<UiConfig>("config", refresh.tick, true);
  const [plain, setPlain] = useState(() => localStorage.getItem("next.plain") === "1");
  const [source, setSource] = useState<Source | null>(null);
  const [jump, setJump] = useState(false);

  const wasReady = useRef(true);
  const { now } = refresh;
  useEffect(() => {
    if (!status) return;
    if (status.ready && !wasReady.current) now();
    wasReady.current = status.ready;
  }, [status, now]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setJump((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const app = useMemo(() => {
    const sessions = list.data?.sessions ?? [];
    return { refresh, sessions, byId: new Map(sessions.map((s) => [s.sessionId, s])), plain, showCost: config.data?.showCost ?? false, openSource: setSource };
  }, [list.data, refresh, plain, config.data]);

  const session = route.id ? app.byId.get(route.id) : undefined;
  const pageName = route.view === "session" ? (session?.title ?? "Session") : NAV.find((n) => n.view === route.view)!.name;
  useEffect(() => {
    document.title = `${pageName} · Session observatory`;
  }, [pageName]);

  const page = ((): JSX.Element => {
    if (status && !status.files) return <FirstRead status={status} />;
    if (!list.data) return list.error ? <Problem text={list.error} retry={list.retry} /> : <Loading what="your sessions" />;
    // Whether costs are shown is not known before this.
    if (!config.data) return config.error ? <Problem text={config.error} retry={config.retry} /> : <Loading what="the configuration" />;
    switch (route.view) {
      case "now": return <Now />;
      case "sessions": return <Sessions />;
      case "session": return route.records ? <Records key={route.id} id={route.id!} params={route.params} /> : <Replay key={`${route.id}/${route.params.get("agent")}`} id={route.id!} params={route.params} />;
      case "map": return <MapView params={route.params} />;
      case "spend": return <Spend params={route.params} />;
      case "setup": return <Setup />;
    }
  })();

  return (
    <AppContext.Provider value={app}>
      <div className="app">
        <a className="skip" href="#main">Skip to the page</a>
        <aside>
          <div className="brand"><i aria-hidden="true"><b /><b /><b /><b /></i>Session observatory</div>
          <div className="seg versions" role="group" aria-label="Version">
            <a href={classicUrl(location.pathname + location.search)}>Classic</a>
            <a {...linkTo(location.pathname + location.search)} aria-current="true">New</a>
          </div>
          <button className="jump" onClick={() => setJump(true)}><span>Find anything</span><kbd>⌘K</kbd></button>
          <nav aria-label="Pages">
            {NAV.map((n) => (
              <a key={n.view} {...linkTo(urlOf(n.path))} aria-current={n.view === route.view || (n.view === "sessions" && route.view === "session") ? "page" : undefined}>
                <svg viewBox="0 0 18 18" aria-hidden="true">{n.icon}</svg>
                {n.name}
              </a>
            ))}
          </nav>
          <div className="low">
            <RefreshControl refresh={refresh} />
            <Toggle on={!plain} onChange={(on) => { localStorage.setItem("next.plain", on ? "0" : "1"); animate(() => setPlain(!on)); }}>Interpretations</Toggle>
            <ThemePicker />
          </div>
        </aside>
        <main id="main" tabIndex={-1}>
          {status?.stopped && <p className="reading" role="alert">The process that reads the transcripts stopped, so this page may be behind. It is being started again. The log of the service says why it ended.</p>}
          {status && status.files > 0 && !status.stopped && !status.ready && status.total > 0 && (
            <div className="reading" role="status">
              <span>{`Reading older transcripts, ${exact(status.done)} of ${exact(status.total)}. Totals grow until this is done.`}</span>
              <progress value={status.done} max={status.total} />
            </div>
          )}
          <Boundary of={`${route.view}/${route.id ?? ""}/${route.records}/${route.params.get("agent") ?? ""}`}>{page}</Boundary>
        </main>
      </div>
      <Palette open={jump} onClose={() => setJump(false)} />
      <Boundary of={source}><SourceDrawer source={source} onClose={() => setSource(null)} /></Boundary>
    </AppContext.Provider>
  );
}

function FirstRead({ status }: { status: DeepStatus }): JSX.Element {
  return (
    <div className="first" role="status">
      <h1>{status.ready ? "No sessions yet" : "Reading your sessions"}</h1>
      <p>{status.ready ? "Claude Code has not written any transcripts on this computer. Start a session and refresh this page." : "The newest come first. This happens once and takes a few seconds."}</p>
      {!status.ready && <progress value={status.done} max={status.total || 1} />}
    </div>
  );
}

function RefreshControl({ refresh }: { refresh: ReturnType<typeof useRefresh> }): JSX.Element {
  const say = refresh.down ? "The viewer is not responding" : refresh.failed ? "The last refresh failed" : refresh.pending ? "There is something new" : `Up to date at ${clock(refresh.at)}`;
  return (
    <div className="refresh">
      <button className={`btn ${refresh.pending || refresh.failed ? "news" : ""}`} onClick={refresh.now}>
        <svg viewBox="0 0 18 18" aria-hidden="true" key={refresh.tick} className={refresh.tick ? "turn" : ""}><path d="M14.500 9a5.500 5.500 0 1 1-1.700-4M14.500 2.500v3.200h-3.200" /></svg>
        Refresh
      </button>
      <div className="every">
        {/* By hand comes last: this near the bottom, a list has more room above. */}
        <Choice small label="Refresh by itself" value={String(refresh.every)} onChange={(s) => refresh.setEvery(Number(s))} options={[...REFRESH_EVERY].reverse().map((s) => ({ value: String(s), name: s ? `Every ${s} s` : "By hand" }))} />
      </div>
      <small role="status">{say}</small>
    </div>
  );
}

