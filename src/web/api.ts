import { useCallback, useEffect, useState } from "react";
import type { StatsResponse } from "../shared/stats.js";
import type { IndexStatus, LineageResponse, SessionDetailResponse, SessionsResponse, TimelineResponse, UiConfig } from "../shared/types.js";

type Params = Record<string, string | number | null | undefined>;

async function get<T>(path: string, params: Params = {}): Promise<T> {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  }
  const query = p.toString();
  const res = await fetch(`/api/${path}${query ? `?${query}` : ""}`);
  if (!res.ok) throw new Error(res.status === 404 ? "Not found in the index" : `The server answered ${res.status}`);
  return (await res.json()) as T;
}

export const fetchSessions = (params: Params): Promise<SessionsResponse> => get("sessions", params);
export const fetchSession = (id: string): Promise<SessionDetailResponse> => get(`sessions/${encodeURIComponent(id)}`);
export const fetchLineage = (params: Params): Promise<LineageResponse> => get("lineage", params);
export const fetchTimeline = (params: Params): Promise<TimelineResponse> => get("timeline", params);
export const fetchStats = (params: Params): Promise<StatsResponse> => get("stats", params);
export const fetchStatus = (): Promise<IndexStatus> => get("status");
export const fetchConfig = (): Promise<UiConfig> => get("config");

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
    load()
      .then((data) => current && setState({ key, data, error: null }))
      .catch((e: unknown) => current && setState((s) => ({ key, data: s.key === key ? s.data : null, error: e instanceof Error ? e.message : String(e) })));
    return () => {
      current = false;
    };
    // `load` closes over nothing that `key` does not name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { data: state.data, error: state.error, stale: state.key !== key, retry };
}

const REFRESH_MS = 2000;

/** Counts index changes, at most one step per REFRESH_MS: a busy session writes constantly. */
export function useIndexTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const source = new EventSource("/api/events");
    let timer: number | undefined;
    source.addEventListener("reindexed", () => {
      timer ??= window.setTimeout(() => {
        timer = undefined;
        setTick((n) => n + 1);
      }, REFRESH_MS);
    });
    return () => {
      source.close();
      window.clearTimeout(timer);
    };
  }, []);
  return tick;
}
