import { useSyncExternalStore, type MouseEvent } from "react";

/** View, range, folder, filter, sort and open session live in the URL, so a view can be reopened. */
export type View = "sessions" | "map" | "timeline" | "insights";
export const VIEWS: readonly View[] = ["sessions", "map", "timeline", "insights"];
export const VIEW_LABEL: Record<View, string> = { sessions: "Sessions", map: "Map", timeline: "Timeline", insights: "Insights" };

export interface UrlState {
  view: View;
  range: string;
  group: string;
  q: string;
  sort: string;
  dir: "asc" | "desc";
  /** The session open in the inspector. */
  session: string;
}

export const DEFAULTS: UrlState = { view: "sessions", range: "7d", group: "", q: "", sort: "lastActivity", dir: "desc", session: "" };

export function parseUrl(pathname: string, search: string): UrlState {
  const p = new URLSearchParams(search);
  const segment = pathname.split("/")[1] ?? "";
  return {
    view: VIEWS.find((v) => v === segment) ?? DEFAULTS.view,
    range: p.get("range") || DEFAULTS.range,
    group: p.get("folder") ?? "",
    q: p.get("q") ?? "",
    sort: p.get("sort") || DEFAULTS.sort,
    dir: p.get("dir") === "asc" ? "asc" : "desc",
    session: p.get("session") ?? "",
  };
}

export function toUrl(s: UrlState): string {
  const p = new URLSearchParams();
  if (s.range !== DEFAULTS.range) p.set("range", s.range);
  if (s.group) p.set("folder", s.group);
  if (s.q) p.set("q", s.q);
  if (s.sort !== DEFAULTS.sort) p.set("sort", s.sort);
  if (s.dir !== DEFAULTS.dir) p.set("dir", s.dir);
  if (s.session) p.set("session", s.session);
  const query = p.toString();
  return `/${s.view === "sessions" ? "" : s.view}${query ? `?${query}` : ""}`;
}

const listeners = new Set<() => void>();
const snapshot = (): string => location.pathname + location.search;

function subscribeUrl(fn: () => void): () => void {
  listeners.add(fn);
  window.addEventListener("popstate", fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("popstate", fn);
  };
}

/** `replace` is for typing, where every keystroke would otherwise be a Back stop. */
export function navigate(patch: Partial<UrlState>, replace = false): void {
  const next = toUrl({ ...parseUrl(location.pathname, location.search), ...patch });
  if (next === snapshot()) return;
  history[replace ? "replaceState" : "pushState"](null, "", next);
  for (const fn of listeners) fn();
}

/** Follow a link inside the app, leaving ⌘-click and friends to the browser. */
export function follow(e: MouseEvent, patch: Partial<UrlState>): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(patch);
}

export function useUrl(): UrlState {
  useSyncExternalStore(subscribeUrl, snapshot);
  return parseUrl(location.pathname, location.search);
}
