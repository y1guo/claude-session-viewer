import { Component, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { DeepStatus } from "../shared/deep.js";
import type { SessionsResponse, UiConfig } from "../shared/types.js";
import { get, useRefresh } from "../web/api.js";
import { classicUrl } from "../web/versions.js";
import { AppContext, useAnswer, useApp, type Source } from "./data.js";
import { Edge, savedWidth } from "./Edge.js";
import { clock, exact, relative, STATE } from "./format.js";
import { useOpened } from "./opened.js";
import { Palette } from "./Palette.js";
import { urlOf, useRoute, type View } from "./route.js";
import { SourceDrawer } from "./Source.js";
import { linkTo, Loading, Problem, sessionLink } from "./ui.js";
import { Guide } from "./views/Guide.js";
import { Tips } from "./Tip.js";
import { MapView } from "./views/MapView.js";
import { Now } from "./views/Now.js";
import { Records } from "./views/Records.js";
import { Replay } from "./views/Replay.js";
import { Sessions } from "./views/Sessions.js";
import { Settings } from "./views/Settings.js";
import { Setup } from "./views/Setup.js";
import { Spend } from "./views/Spend.js";

const NAV: { view: View; path: string; name: string; icon: JSX.Element }[] = [
  { view: "now", path: "", name: "Now", icon: <path d="M1.5 9h3.2l2-5.5 3.6 11 2.2-5.5h4" /> },
  { view: "sessions", path: "sessions", name: "Sessions", icon: <path d="M2 14.5V11l4-3 3 2 3-6.5 4 3v8z" /> },
  { view: "map", path: "map", name: "Map", icon: <><circle cx="3.5" cy="9" r="2" /><circle cx="14.5" cy="4" r="2" /><circle cx="14.5" cy="14" r="2" /><path d="M5.5 9c4 0 3-5 7-5M5.500 9c4 0 3 5 7 5" /></> },
  { view: "spend", path: "spend", name: "Spend", icon: <path d="M2 5h14M2 9h9M2 13h5" /> },
  { view: "setup", path: "setup", name: "Overhead", icon: <path d="M9 2 2 5.500 9 9l7-3.500zM2 9l7 3.500L16 9M2 12.500 9 16l7-3.500" /> },
];
const FOOT: typeof NAV = [
  { view: "settings", path: "settings", name: "Settings", icon: <><path d="M2 5.500h7M13 5.500h3M2 12.500h3M9 12.500h7" /><circle cx="11" cy="5.500" r="2" /><circle cx="7" cy="12.500" r="2" /></> },
  { view: "guide", path: "guide", name: "Guide", icon: <><circle cx="9" cy="9" r="7" /><path d="M7 7.200a2 2 0 1 1 2.700 1.900c-.5.200-.7.500-.7 1.100M9 12.600v.1" /></> },
];

/** Pages of words and short lists, which gain nothing from a very wide window. */
const CALM: View[] = ["setup", "settings", "guide"];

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

export default function App(): JSX.Element {
  const route = useRoute();
  const refresh = useRefresh(`${route.view}/${route.id ?? ""}`);
  const status = useStatus(refresh.tick);
  const list = useAnswer<SessionsResponse>("sessions?limit=10000", refresh.tick, true);
  const config = useAnswer<UiConfig>("config", refresh.tick, true);
  const [plain, showPlain] = useState(() => localStorage.getItem("next.plain") === "1");
  const setPlain = useCallback((on: boolean) => {
    localStorage.setItem("next.plain", on ? "1" : "0");
    showPlain(on);
  }, []);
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
    return { refresh, sessions, byId: new Map(sessions.map((s) => [s.sessionId, s])), plain, setPlain, showCost: config.data?.showCost ?? false, openSource: setSource };
  }, [list.data, refresh, plain, setPlain, config.data]);

  const session = route.id ? app.byId.get(route.id) : undefined;
  const pageName = route.view === "session" ? (session?.title ?? "Session") : [...NAV, ...FOOT].find((n) => n.view === route.view)!.name;
  useEffect(() => {
    document.title = `${pageName} · Session observatory`;
  }, [pageName]);

  const page = ((): JSX.Element => {
    if (route.view === "settings") return <Settings />;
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
      case "guide": return <Guide />;
    }
  })();

  return (
    <AppContext.Provider value={app}>
      <div className="app" style={{ "--wider": savedWidth() } as CSSProperties}>
        <a className="skip" href="#main">Skip to the page</a>
        <aside>
          <div className="brand"><i aria-hidden="true"><b /><b /><b /><b /></i>Session observatory</div>
          <button className="jump" data-tip="Find a session, a page, or words from any conversation." onClick={() => setJump(true)}><span>Find anything</span><kbd>⌘K</kbd></button>
          <nav aria-label="Pages">
            {NAV.map((n) => (
              <a key={n.view} {...linkTo(urlOf(n.path))} aria-current={n.view === route.view || (n.view === "sessions" && route.view === "session") ? "page" : undefined}>
                <svg viewBox="0 0 18 18" aria-hidden="true">{n.icon}</svg>
                {n.name}
              </a>
            ))}
          </nav>
          <Near current={route.id} />
          <div className="low">
            <RefreshControl refresh={refresh} />
            <div className="foot">
              {FOOT.map((n) => <a key={n.view} {...linkTo(urlOf(n.path))} aria-label={n.name} aria-current={n.view === route.view ? "page" : undefined}><svg viewBox="0 0 18 18" aria-hidden="true">{n.icon}</svg>{n.name}</a>)}
              <a href={classicUrl(location.pathname + location.search)} aria-label="Classic version" data-tip="Open this page in the classic version. A switch there brings you back."><svg viewBox="0 0 18 18" aria-hidden="true"><path d="M3 6h11l-3-3M15 12H4l3 3" /></svg>Classic</a>
            </div>
          </div>
        </aside>
        <Edge />
        <main id="main" tabIndex={-1} className={CALM.includes(route.view) ? "calm" : undefined}>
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
      <Tips />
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

const NEAR = 6;
/** What is open now, and what was opened here before. Like every page, it only changes with a refresh. */
function Near({ current }: { current: string | null }): JSX.Element {
  const { sessions, byId } = useApp();
  const [opened, add] = useOpened();
  // In the order they were started, which activity does not change.
  const open = sessions.filter((s) => s.live === "busy" || s.live === "idle" || s.live === "running").sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  const before = opened.flatMap((id) => byId.get(id) ?? []).filter((s) => !open.slice(0, NEAR).includes(s)).slice(0, NEAR);
  // A session that is already in sight keeps its place, so that a press moves nothing.
  const inSight = current !== null && opened.includes(current) && [...open.slice(0, NEAR), ...before].some((s) => s.sessionId === current);
  useEffect(() => {
    if (current) add(current, inSight);
  }, [current]);
  return (
    <nav className="nearby" aria-label="Sessions close at hand">
      {([["Open now", open], ["Viewed recently", before]] as const).map(([name, list]) => list.length > 0 && (
        <section key={name}>
          <h2>{name}</h2>
          {list.slice(0, NEAR).map((s) => (
            <a key={s.sessionId} {...sessionLink(s.sessionId)} aria-current={s.sessionId === current ? "page" : undefined} data-tip={`${s.title}\n${STATE[s.live].name}, ${s.projectGroup}, ${relative(s.lastActivityAt)}`}>
              <i className={`dot ${STATE[s.live].className}`} aria-hidden="true" />
              <span>{s.title}</span>
            </a>
          ))}
        </section>
      ))}
    </nav>
  );
}

function RefreshControl({ refresh }: { refresh: ReturnType<typeof useRefresh> }): JSX.Element {
  const say = refresh.down ? "The viewer is not responding" : refresh.failed ? "The last refresh failed" : refresh.pending ? "There is something new" : `Up to date at ${clock(refresh.at)}`;
  return (
    <div className="refresh">
      <button className={`btn ${refresh.pending || refresh.failed ? "news" : ""}`} data-tip={`Load everything on this page again. ${refresh.every ? `This also happens every ${refresh.every} seconds` : "The page never does so by itself"}, unless you change it in the settings.`} onClick={refresh.now}>
        <svg viewBox="0 0 18 18" aria-hidden="true" key={refresh.tick} className={refresh.tick ? "turn" : ""}><path d="M14.500 9a5.500 5.500 0 1 1-1.700-4M14.500 2.500v3.200h-3.200" /></svg>
        Refresh
      </button>
      <small className="at" role="status">{say}</small>
    </div>
  );
}
