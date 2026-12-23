import { createContext, useContext } from "react";
import type { SessionRow } from "../shared/types.js";
import { get, useLoad, type Refresh } from "../web/api.js";

/** Recent answers, so that a page already seen, or pointed at, opens complete. */
const cache = new Map<string, unknown>();
const KEEP = 60;

async function load<T>(key: string, path = key): Promise<T> {
  const data = await get<T>(path);
  cache.delete(key);
  cache.set(key, data);
  if (cache.size > KEEP) cache.delete(cache.keys().next().value!);
  return data;
}

export const prefetch = (path: string): void => {
  if (!cache.has(path)) load(path).catch(() => undefined); // opening the page will report it
};

export interface Answer<T> { data: T | null; error: string | null; retry: () => void;
  /** The server has answered since this was asked for; until then `data` may be an earlier answer. */
  fresh: boolean;
}

/**
 * `keep` leaves the last answer up while the next one loads. A null key loads nothing. Where the
 * address holds the time, `path` builds it when it is asked for, so that the key stays the same
 * and a refresh that fails leaves the page as it was.
 */
export function useApi<T>(key: string | null, keep = false, path?: () => string): Answer<T> {
  const { refresh } = useApp();
  return useAnswer(key, refresh.tick, keep, path);
}

export function useAnswer<T>(key: string | null, tick: number, keep = false, path?: () => string): Answer<T> {
  const r = useLoad<T | null>(key ?? "", () => (key ? load<T>(key, path?.()) : Promise.resolve(null)), tick);
  const data = r.stale ? ((key && (cache.get(key) as T | undefined)) || (keep ? r.data : null)) : r.data;
  return { data: data ?? null, error: r.stale ? null : r.error, retry: r.retry, fresh: !r.stale };
}

export interface Figure { tag: "Recorded" | "Calculated" | "Estimated" | "Interpretation"; name: string; how: string }
export interface Source {
  title: string;
  figures?: Figure[];
  lines?: { file: number; n: number; what: string }[];
}

interface AppState {
  refresh: Refresh;
  sessions: SessionRow[];
  byId: Map<string, SessionRow>;
  /** Interpretations are switched off. */
  plain: boolean;
  setPlain: (plain: boolean) => void;
  showCost: boolean;
  openSource: (s: Source) => void;
}
export const AppContext = createContext<AppState | null>(null);
export function useApp(): AppState {
  const app = useContext(AppContext);
  if (!app) throw new Error("AppContext missing");
  return app;
}
