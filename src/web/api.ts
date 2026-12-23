import { createContext, useCallback, useEffect, useState } from "react";
import type { StatsResponse } from "../shared/stats.js";
import type { LineageResponse, SessionDetailResponse, SessionsResponse, TimelineResponse, UiConfig } from "../shared/types.js";

type Params = Record<string, string | number | null | undefined>;

export async function get<T>(path: string, params: Params = {}): Promise<T> {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  }
  const query = p.toString();
  const res = await fetch(`/api/${path}${query ? `?${query}` : ""}`).catch(() => {
    throw new Error("The viewer is not responding. Check that it is still running.");
  });
  if (res.status === 404) throw new Error("This is not in the index. Its transcript may have been deleted from this computer.");
  if (!res.ok) throw new Error(`The viewer answered with error ${res.status}.`);
  return (await res.json()) as T;
}

export const fetchSessions = (params: Params): Promise<SessionsResponse> => get("sessions", params);
export const fetchSession = (id: string): Promise<SessionDetailResponse> => get(`sessions/${encodeURIComponent(id)}`);
export const fetchLineage = (params: Params): Promise<LineageResponse> => get("lineage", params);
export const fetchTimeline = (params: Params): Promise<TimelineResponse> => get("timeline", params);
export const fetchStats = (params: Params): Promise<StatsResponse> => get("stats", params);
export const fetchConfig = (): Promise<UiConfig> => get("config");

const REFRESH_FAILED = "refreshfailed";
const RECONNECT_MS = 3000;
/** Requests under way anywhere on the page. */
let loading = 0;

interface Loaded<T> {
  data: T | null;
  error: string | null;
  /** The data on screen belongs to an earlier request. */
  stale: boolean;
  retry: () => void;
}

/**
 * Load again whenever `key` or `tick` changes, and keep showing the previous result until
 * the new one lands. Only the newest request may write: responses can arrive out of order.
 */
export function useLoad<T>(key: string, load: () => Promise<T>, tick = 0): Loaded<T> {
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null }>({ key: "", data: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    loading++;
    load()
      .finally(() => loading--)
      .then((data) => current && setState({ key, data, error: null }))
      .catch((e: unknown) => {
        if (!current) return;
        setState((s) => ({ key, data: s.key === key ? s.data : null, error: e instanceof Error ? e.message : String(e) }));
        // The view keeps its old data without a word, so the refresh control has to say it.
        if (state.key === key && state.data) window.dispatchEvent(new Event(REFRESH_FAILED));
      });
    return () => {
      current = false;
    };
    // `load` closes over nothing that `key` does not name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { data: state.data, error: state.error, stale: state.key !== key, retry };
}

/** Seconds between automatic refreshes; 0 is off. */
export const REFRESH_EVERY = [0, 5, 15, 30, 60] as const;

export interface Refresh {
  /** Goes up by one each time everything on screen should load again. */
  tick: number;
  now: () => void;
  /** When everything on screen last loaded together, not counting a refresh that failed. */
  at: number;
  /** The index has changed since then. */
  pending: boolean;
  /** The last refresh failed, so at least part of the page is still the older data. */
  failed: boolean;
  /** The server cannot be reached. */
  down: boolean;
  every: number;
  setEvery: (seconds: number) => void;
}

interface LoadState {
  scope: string;
  tick: number;
  at: number;
  pending: boolean;
  /** What a failed refresh goes back to. */
  before: { at: number; pending: boolean };
}

/** While a refresh is still under way its own time is not proven, so the one before it stays. */
const nextLoad = (l: LoadState, scope: string): LoadState => ({
  scope, tick: l.tick + 1, at: Date.now(), pending: false, before: loading > 0 ? { at: l.before.at, pending: l.before.pending || l.pending } : { at: l.at, pending: l.pending },
});

export const RefreshContext = createContext<Refresh | null>(null);

/**
 * Decides when the page may change. Busy sessions rewrite the index every few seconds, and a
 * list that follows them reorders under the reader, so by default it only notes that there is
 * something new. A new `scope` replaces what is on screen anyway, so it loads everything again.
 */
export function useRefresh(scope: string): Refresh {
  const [load, setLoad] = useState<LoadState>(() => ({ scope, tick: 0, at: Date.now(), pending: false, before: { at: Date.now(), pending: false } }));
  const [failed, setFailed] = useState(false);
  const [down, setDown] = useState(false);
  const [every, setEvery] = useState<number>(() => REFRESH_EVERY.find((s) => String(s) === localStorage.getItem("refresh")) ?? 0);

  const now = useCallback(() => {
    setLoad((l) => nextLoad(l, l.scope));
    setFailed(false);
  }, []);
  if (load.scope !== scope) {
    setLoad(nextLoad(load, scope));
    setFailed(false);
  }

  useEffect(() => {
    let source: EventSource;
    let timer: number | undefined;
    let lost = false;
    const setPending = (): void => setLoad((l) => (l.pending ? l : { ...l, pending: true }));
    const connect = (): void => {
      source = new EventSource("/api/events");
      source.addEventListener("reindexed", setPending);
      source.onopen = () => {
        setDown(false);
        // Changes made while disconnected were never announced.
        if (lost) setPending();
        lost = false;
      };
      source.onerror = () => {
        lost = true;
        setDown(true);
        // The browser retries a dropped connection, but gives up on an error response.
        if (source.readyState === EventSource.CLOSED) timer = window.setTimeout(connect, RECONNECT_MS);
      };
    };
    const onFailed = (): void => {
      setFailed(true);
      setLoad((l) => ({ ...l, at: l.before.at, pending: l.pending || l.before.pending }));
    };
    connect();
    window.addEventListener(REFRESH_FAILED, onFailed);
    return () => {
      source.close();
      window.clearTimeout(timer);
      window.removeEventListener(REFRESH_FAILED, onFailed);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("refresh", String(every));
    if (!every) return;
    const timer = window.setInterval(() => !document.hidden && now(), every * 1000);
    return () => window.clearInterval(timer);
  }, [every, now]);

  return { tick: load.tick, now, at: load.at, pending: load.pending, failed, down, every, setEvery };
}
