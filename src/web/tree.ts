import type { LineageAgent, LineageSession, SessionRow } from "../shared/types.js";

export const isOpen = (r: SessionRow): boolean => r.live === "busy" || r.live === "idle" || r.live === "running";

export interface TreeNode<R extends SessionRow = SessionRow> {
  row: R;
  /** Shown only to place its children; it is not among the rows that were asked for. */
  outside: boolean;
  children: TreeNode<R>[];
  /** Newest activity anywhere in the family, so a parent moves with the work it started. */
  latest: number;
}

/** Several sessions that did the same thing, shown as one line. */
export type Item<R extends SessionRow = SessionRow> =
  | { kind: "one"; node: TreeNode<R> }
  | { kind: "run"; key: string; title: string; nodes: TreeNode<R>[] };

/** Nest each session under the one that started it. Input order is kept among siblings. */
export function buildForest<R extends SessionRow>(rows: R[], ancestors: R[] = []): TreeNode<R>[] {
  const nodes = new Map<string, TreeNode<R>>();
  for (const [list, outside] of [[rows, false], [ancestors, true]] as const) {
    for (const row of list) {
      if (!nodes.has(row.sessionId)) nodes.set(row.sessionId, { row, outside, children: [], latest: row.lastActivityAt ?? 0 });
    }
  }
  // A corrupt transcript could make two sessions each other's parent; both then stay roots.
  const inCycle = (id: string): boolean => {
    const seen = new Set<string>();
    for (let at = nodes.get(id)?.row.parentId; at && !seen.has(at); at = nodes.get(at)?.row.parentId) {
      if (at === id) return true;
      seen.add(at);
    }
    return false;
  };
  const roots: TreeNode<R>[] = [];
  for (const [id, node] of nodes) {
    const parent = node.row.parentId ? nodes.get(node.row.parentId) : undefined;
    if (parent && !inCycle(id)) parent.children.push(node);
    else roots.push(node);
  }
  const settle = (n: TreeNode<R>): number => (n.latest = Math.max(n.latest, ...n.children.map(settle)));
  roots.forEach(settle);
  return roots;
}

export const familyIsOpen = (n: TreeNode): boolean => isOpen(n.row) || n.children.some(familyIsOpen);

const FOLD_AT = 3;

/**
 * Fold siblings with the same name and folder. Anything open or with a family stays visible.
 * `scope` tells runs with the same name in different places apart.
 */
export function foldRepeats<R extends SessionRow>(nodes: TreeNode<R>[], scope = ""): Item<R>[] {
  const keyOf = (n: TreeNode<R>): string | null =>
    n.children.length || isOpen(n.row) ? null : `${n.row.projectGroup}\n${n.row.title.toLowerCase()}`;
  const groups = new Map<string, TreeNode<R>[]>();
  for (const n of nodes) {
    const key = keyOf(n);
    if (key !== null) groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const out: Item<R>[] = [];
  const placed = new Set<string>();
  for (const node of nodes) {
    const key = keyOf(node);
    const same = key === null ? [] : groups.get(key)!;
    if (key === null || same.length < FOLD_AT) out.push({ kind: "one", node });
    else if (!placed.has(key)) {
      placed.add(key);
      out.push({ kind: "run", key: `${scope}\n${key}`, title: node.row.title, nodes: same });
    }
  }
  return out;
}

interface Section {
  key: string;
  label: string;
  nodes: TreeNode[];
}

/** Open sessions first, then one section per local day, newest first. */
export function sections(roots: TreeNode[], now: number): Section[] {
  const sorted = [...roots].sort((a, b) => b.latest - a.latest);
  const out: Section[] = [];
  const open = sorted.filter(familyIsOpen);
  if (open.length) out.push({ key: "open", label: "Open now", nodes: open });
  for (const node of sorted) {
    if (familyIsOpen(node)) continue;
    const label = dayLabel(node.latest, now);
    const last = out.at(-1);
    if (last && last.key !== "open" && last.label === label) last.nodes.push(node);
    else out.push({ key: label, label, nodes: [node] });
  }
  return out;
}

export function dayLabel(ts: number, now: number): string {
  if (!ts) return "No activity recorded";
  const midnight = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
  // Rounded, because a day is 23 or 25 hours long when the clocks change.
  const days = Math.round((midnight(now) - midnight(ts)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear();
  return new Date(ts).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

// --- map ----------------------------------------------------------------------------

export type MapNode = {
  id: string;
  children: MapNode[];
  /** Children start hidden, because there are many or they are detail. */
  folded: boolean;
} & (
  | { kind: "project"; name: string }
  | { kind: "missing" }
  | { kind: "session"; row: LineageSession }
  | { kind: "run"; title: string }
  | { kind: "agents"; count: number; types: string }
  | { kind: "agent"; agent: LineageAgent }
);

export interface Placed {
  node: MapNode;
  parent: Placed | null;
  depth: number;
  /** Row index; a parent shares the row of its first child, so it stays in sight. */
  row: number;
}

function agentNodes(session: LineageSession): MapNode[] {
  const ids = new Set(session.agents.map((a) => a.agentId));
  const under = (parent: string | null): MapNode[] =>
    session.agents
      .filter((a) => (a.parentAgentId && ids.has(a.parentAgentId) ? a.parentAgentId : null) === parent)
      .map((agent) => ({ id: `${session.sessionId}/${agent.agentId}`, kind: "agent", agent, children: under(agent.agentId), folded: false }));
  if (session.agents.length === 0) return [];
  const byType = new Map<string, number>();
  for (const a of session.agents) byType.set(a.agentType ?? "agent", (byType.get(a.agentType ?? "agent") ?? 0) + 1);
  const types = [...byType].sort((a, b) => b[1] - a[1]).map(([t, n]) => (n > 1 ? `${n} ${t}` : t)).join(", ");
  return [{ id: `${session.sessionId}/agents`, kind: "agents", count: session.agents.length, types, children: under(null), folded: true }];
}

/**
 * One tree per family. A project's threads hang under one node for the project, because the
 * coordinator that started them runs in the cloud and has no transcript of its own here.
 * Sessions whose recorded parent has no transcript here hang under a stand-in for it.
 */
export function buildMap(sessions: LineageSession[], includeAgentOnly: boolean): MapNode[] {
  const byStart = [...sessions].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const sessionNode = (n: TreeNode<LineageSession>): MapNode => ({
    id: n.row.sessionId,
    kind: "session",
    row: n.row,
    children: [...agentNodes(n.row), ...items(n.children, n.row.sessionId)],
    folded: false,
  });
  const items = (nodes: TreeNode<LineageSession>[], scope: string): MapNode[] =>
    foldRepeats(nodes, scope).map((it) =>
      it.kind === "one" ? sessionNode(it.node) : { id: it.key, kind: "run", title: it.title, children: it.nodes.map(sessionNode), folded: true },
    );

  const projects = new Map<string, { name: string; nodes: TreeNode<LineageSession>[] }>();
  const missing = new Map<string, TreeNode<LineageSession>[]>();
  const known = new Set(sessions.map((s) => s.sessionId));
  const trees: { latest: number; node: MapNode }[] = [];
  const latest = (nodes: TreeNode<LineageSession>[]): number => Math.max(...nodes.map((n) => n.latest));
  for (const root of buildForest(byStart)) {
    const { project, coordinatorId, parentId } = root.row;
    if (coordinatorId) {
      const id = project?.id ?? coordinatorId;
      const entry = projects.get(id) ?? { name: project?.name ?? "Unnamed project", nodes: [] };
      entry.nodes.push(root);
      projects.set(id, entry);
    } else if (parentId && !known.has(parentId)) {
      missing.set(parentId, [...(missing.get(parentId) ?? []), root]);
    } else if (root.children.length || parentId || includeAgentOnly) {
      trees.push({ latest: root.latest, node: sessionNode(root) });
    }
  }
  for (const [id, p] of projects) {
    trees.push({ latest: latest(p.nodes), node: { id, kind: "project", name: p.name, children: items(p.nodes, id), folded: false } });
  }
  for (const [id, nodes] of missing) {
    trees.push({ latest: latest(nodes), node: { id, kind: "missing", children: items(nodes, id), folded: false } });
  }
  return trees.sort((a, b) => b.latest - a.latest).map((t) => t.node);
}

/** The nodes above a session, outermost first, or null when this tree does not hold it. */
export function pathTo(node: MapNode, sessionId: string): MapNode[] | null {
  if (node.kind === "session" && node.id === sessionId) return [];
  for (const child of node.children) {
    const rest = pathTo(child, sessionId);
    if (rest) return [node, ...rest];
  }
  return null;
}

/** What the reader opened (true) or closed (false); anything else keeps its default. */
export type Choices = ReadonlyMap<string, boolean>;

/** Place one tree on a grid of columns (depth) and rows. */
export function layoutTree(root: MapNode, choices: Choices): { placed: Placed[]; rows: number } {
  const placed: Placed[] = [];
  let next = 0;
  const place = (node: MapNode, parent: Placed | null, depth: number): void => {
    const me: Placed = { node, parent, depth, row: next };
    placed.push(me);
    const shown = isFolded(node, choices) ? [] : node.children;
    if (shown.length === 0) next++;
    for (const child of shown) place(child, me, depth + 1);
  };
  place(root, null, 0);
  return { placed, rows: next };
}

export const isFolded = (node: MapNode, choices: Choices): boolean => !(choices.get(node.id) ?? !node.folded);
