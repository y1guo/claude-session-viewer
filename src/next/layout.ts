import type { LineageSession } from "../shared/types.js";

const COL = 330;
export const NODE = 268;
export const HEIGHT = 74;
const STEP = 88;
/** Children drawn before the rest are folded into one node. */
const FOLD = 5;

interface Node { key: string; session: LineageSession | null; name: string; count: number; x: number; y: number; /** How many children are folded into this node, and whose they are. */ fold?: { of: string; count: number; cost: number; open: boolean } }
export interface Edge { from: Node; to: Node; weight: number }

/** Families from left to right: whoever started a session is one column before it, level with its first child. */
export function layout(sessions: LineageSession[], open: ReadonlySet<string> = new Set()): { nodes: Node[]; edges: Edge[]; width: number; height: number } {
  const ids = new Set(sessions.map((s) => s.sessionId));
  const childrenOf = new Map<string, LineageSession[]>();
  const roots = new Map<string, { session: LineageSession | null; name: string; latest: number }>();
  for (const s of sessions) {
    const latest = s.lastActivityAt ?? 0;
    const parent = s.parentId && ids.has(s.parentId) ? s.parentId : s.coordinatorId;
    if (!parent) {
      roots.set(s.sessionId, { session: s, name: s.title, latest });
      continue;
    }
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), s]);
    if (parent === s.coordinatorId && !ids.has(parent)) {
      const known = roots.get(parent);
      roots.set(parent, { session: null, name: s.project?.name ?? known?.name ?? "A project", latest: Math.max(latest, known?.latest ?? 0) });
    }
  }
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const placed = new Set<string>();
  let y = 0;
  const cost = (s: LineageSession): number => s.rollup.costUsd ?? 0;
  const place = (key: string, session: LineageSession | null, name: string, depth: number): Node => {
    placed.add(key);
    const children = (childrenOf.get(key) ?? []).filter((c) => !placed.has(c.sessionId)).sort((a, b) => Number(childrenOf.has(b.sessionId)) - Number(childrenOf.has(a.sessionId)) || cost(b) - cost(a));
    const node: Node = { key, session, name, count: children.length, x: depth * COL, y };
    nodes.push(node);
    // Only childless ones fold, so a branch never disappears.
    const parents = children.filter((c) => childrenOf.has(c.sessionId)).length;
    const keep = open.has(key) || children.length <= FOLD + 1 ? children.length : Math.max(FOLD, parents);
    for (const c of children.slice(0, keep)) edges.push({ from: node, to: place(c.sessionId, c, c.title, depth + 1), weight: cost(c) });
    if (children.length > FOLD + 1 && children.length > parents) {
      const rest = children.slice(keep);
      for (const c of rest) placed.add(c.sessionId);
      const spent = rest.reduce((n, c) => n + cost(c), 0);
      const more: Node = { key: `${key}+`, session: null, name: "", count: 0, x: (depth + 1) * COL, y, fold: { of: key, count: rest.length, cost: spent, open: open.has(key) } };
      if (rest.length || open.has(key)) {
        nodes.push(more);
        edges.push({ from: node, to: more, weight: spent });
        y += STEP;
      }
    }
    if (!children.length) y += STEP;
    return node;
  };
  for (const [key, r] of [...roots].sort((a, b) => b[1].latest - a[1].latest)) {
    if (placed.has(key)) continue;
    place(key, r.session, r.name, 0);
    y += 20;
  }
  // Links that go round in a circle have no root; show the sessions all the same.
  for (const s of sessions) if (!placed.has(s.sessionId)) place(s.sessionId, s, s.title, 0);
  return { nodes, edges, width: Math.max(0, ...nodes.map((n) => n.x)) + NODE, height: y };
}
