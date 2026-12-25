import type { LineageSession } from "../shared/types.js";
import type { Option } from "./Choice.js";
import { hasWords, modelName, STATE, wordsOf } from "./format.js";

/**
 * What can be filtered by a list of values. A session matches a list when it has any of the values
 * chosen there. The values stand in the address; `label` is what is read, and `full` a longer form
 * of it. `needless` are values that are not worth a row, from how many of the sessions have each.
 */
export interface Facet {
  key: string; name: string; tip: string; of: (s: LineageSession) => string[]; label?: (value: string) => string; full?: (value: string) => string;
  needless?: (n: ReadonlyMap<string, number>, sessions: LineageSession[]) => Set<string>;
}

const APPS: Record<string, string> = { "claude-desktop": "Claude desktop app", cli: "Terminal", "sdk-cli": "claude -p", "sdk-ts": "Agent SDK, TypeScript", "sdk-py": "Agent SDK, Python" };
const NO_AGENT: Record<string, string> = { none: "No agents", unnamed: "Unnamed kind" };

/** A folder and all that it is in, so that choosing one also finds what ran further down. */
function folders(cwd: string | null): string[] {
  const parts = (cwd ?? "").split("/").filter(Boolean);
  return parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`).reverse();
}
/** Folders nothing ran in itself, when all sessions are below them, or the same ones as in the one below. */
function onTheWay(n: ReadonlyMap<string, number>, sessions: LineageSession[]): Set<string> {
  const out = new Set([...n].filter(([, count]) => count === sessions.length).map(([v]) => v));
  for (const [v, count] of n) {
    const above = v.slice(0, v.lastIndexOf("/"));
    if (n.get(above) === count) out.add(above);
  }
  for (const s of sessions) if (s.cwd) out.delete(s.cwd);
  return out;
}
/** The end of a path says the most. */
export const shortPath = (path: string): string => (path.split("/").length > 3 ? `…/${path.split("/").slice(-2).join("/")}` : path);

export const FACETS: Facet[] = [
  { key: "project", name: "Project", tip: "The project a session belongs to, as in the list of sessions.", of: (s) => [s.projectGroup] },
  { key: "folder", name: "Folder", tip: "The folder a session worked in, or any folder above it.", of: (s) => folders(s.cwd), label: shortPath, full: String, needless: onTheWay },
  { key: "branch", name: "Branch", tip: "The git branch a session worked on.", of: (s) => (s.gitBranch ? [s.gitBranch] : []) },
  { key: "model", name: "Model", tip: "A model that the session or its agents used.", of: (s) => [...new Set(s.models.map(modelName))] },
  { key: "agents", name: "Agents", tip: "The kinds of agents a session started.", of: (s) => (s.agents.length ? [...new Set(s.agents.map((a) => a.agentType ?? "unnamed"))] : ["none"]), label: (v) => NO_AGENT[v] ?? v },
  { key: "app", name: "Run from", tip: "What ran Claude Code: the desktop app, a terminal, or a program.", of: (s) => (s.entrypoint ? [s.entrypoint] : []), label: (v) => APPS[v] ?? v },
  { key: "state", name: "State", tip: "What a session is doing, as on the page Now.", of: (s) => [s.live], label: (v) => STATE[v as keyof typeof STATE]?.name ?? v },
];
export const COSTS = [1, 5, 20, 100];

export interface Filter { text: string; cost: number; chosen: Record<string, string[]> }

/** Several values in one part of the address. Names may have a comma in them. */
export const join = (values: string[]): string => values.map((v) => v.replace(/[%,]/g, encodeURIComponent)).join(",");
export const split = (text: string): string[] => text.split(",").filter(Boolean).map((v) => {
  try { return decodeURIComponent(v); } catch { return v; }
});

export const readFilter = (params: URLSearchParams): Filter => ({
  text: params.get("q") ?? "",
  cost: Number(params.get("cost")) || 0,
  chosen: Object.fromEntries(FACETS.map((f) => [f.key, split(params.get(f.key) ?? "")])),
});
export const isEmpty = (f: Filter): boolean => !f.text.trim() && !f.cost && FACETS.every(({ key }) => !f.chosen[key]?.length);

/** Whether a session passes, `except` for one facet: its own list offers what the others leave. */
export function passes(s: LineageSession, f: Filter, except?: string): boolean {
  if (f.cost && (s.rollup.costUsd ?? 0) < f.cost) return false;
  const words = wordsOf(f.text);
  if (words.length) {
    const text = [s.title, s.projectGroup, s.gitBranch, s.cwd, s.project?.name, s.sessionId, ...s.agents.flatMap((a) => [a.description, a.agentType])].join(" ");
    if (!hasWords(text, words)) return false;
  }
  return FACETS.every(({ key, of }) => {
    const wanted = f.chosen[key] ?? [];
    return key === except || !wanted.length || of(s).some((v) => wanted.includes(v));
  });
}

/** The sessions that match, and those before them up to the root, so that each still hangs in its tree. */
export function narrow(sessions: LineageSession[], f: Filter): { shown: LineageSession[]; matches: ReadonlySet<string> } {
  const matches = new Set(sessions.filter((s) => passes(s, f)).map((s) => s.sessionId));
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  const keep = new Set<string>();
  for (const id of matches) for (let s = byId.get(id); s && !keep.has(s.sessionId); s = byId.get(s.parentId ?? "")) keep.add(s.sessionId);
  return { shown: sessions.filter((s) => keep.has(s.sessionId)), matches };
}

/** The values of a facet with how many sessions have each, the most first. What is chosen stays in the list. */
export function optionsOf(facet: Facet, sessions: LineageSession[], f: Filter): Option[] {
  const chosen = f.chosen[facet.key] ?? [];
  const n = new Map<string, number>(chosen.map((v) => [v, 0]));
  const left = sessions.filter((s) => passes(s, f, facet.key));
  for (const s of left) for (const v of facet.of(s)) n.set(v, (n.get(v) ?? 0) + 1);
  const needless = facet.needless?.(n, left);
  const label = facet.label ?? ((v: string) => v);
  return [...n].filter(([v]) => chosen.includes(v) || !needless?.has(v)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([value, count]) => ({ value, name: label(value), note: count.toLocaleString(), also: facet.full?.(value) }));
}

/** Whether a facet can tell sessions apart: some have one of its values and some do not. */
export function tellsApart(facet: Facet, sessions: LineageSession[]): boolean {
  const n = new Map<string, number>();
  for (const s of sessions) for (const v of facet.of(s)) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n.values()].some((count) => count < sessions.length);
}
