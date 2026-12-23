import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

const BASE = "/next";
export type View = "now" | "sessions" | "session" | "map" | "spend" | "setup" | "settings" | "guide";
export interface Route {
  view: View;
  id: string | null;
  records: boolean;
  params: URLSearchParams;
}

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach((l) => l());
window.addEventListener("popstate", notify);

const read = (): string => location.pathname + location.search;

export function parseRoute(url: string): Route {
  const [path = "", query = ""] = url.split("?");
  const [view = "", id = "", tab = ""] = path.slice(BASE.length + 1).split("/");
  const params = new URLSearchParams(query);
  if (view === "session" && id) return { view, id: decodeURIComponent(id), records: tab === "records", params };
  const known = (["sessions", "map", "spend", "setup", "settings", "guide"] as const).find((v) => v === view);
  return { view: known ?? "now", id: null, records: false, params };
}

export function useRoute(): Route {
  return parseRoute(useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, read));
}

export const calm = matchMedia("(prefers-reduced-motion: reduce)");

/** Run a change of the page as one animated step, where the browser can. */
export function animate(change: () => void): void {
  if (!document.startViewTransition || calm.matches || document.hidden) change();
  else document.startViewTransition(() => flushSync(change)).ready.catch(() => undefined);
}

type Params = Record<string, string | number | null | undefined>;
const search = (params: Params): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
export const urlOf = (path: string, params: Params = {}): string => `${BASE}/${path}${search(params)}`;
export const sessionUrl = (id: string, params: Params = {}, tab = ""): string => urlOf(`session/${encodeURIComponent(id)}${tab}`, params);

/** Open another page. */
export function go(url: string): void {
  if (url === read()) return;
  animate(() => {
    history.pushState(null, "", url);
    notify();
    window.scrollTo(0, 0);
  });
}

/** Change what the address says about the page that is already open. */
export function setParams(params: Params): void {
  const p = Object.fromEntries(new URLSearchParams(location.search));
  history.replaceState(null, "", location.pathname + search({ ...p, ...params }));
  notify();
}

/** A choice that the address remembers, so that Back, a reload and a copied link keep it. */
export function useKept(name: string): [string, (value: string) => void] {
  const given = useRoute().params.get(name) ?? "";
  const [value, setValue] = useState(given);
  const written = useRef(given);
  useEffect(() => {
    if (given === written.current) return;
    written.current = given;
    setValue(given);
  }, [given]);
  // Not at every key press: browsers limit how often the address may change.
  useEffect(() => {
    if (value === written.current) return;
    const t = window.setTimeout(() => {
      written.current = value;
      setParams({ [name]: value });
    }, 200);
    return () => window.clearTimeout(t);
  }, [name, value]);
  return [value, setValue];
}
