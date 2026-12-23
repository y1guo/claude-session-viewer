import { useSyncExternalStore, type MouseEvent } from "react";
import { parseUrl, toUrl, type UrlState } from "./address.js";

export * from "./address.js";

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
