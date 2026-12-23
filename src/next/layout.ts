import type { LineageSession } from "../shared/types.js";

const NODE = 268;
const HEIGHT = 74;
const GAP = 14;
/** Room for the lines between a session and those it started. */
const LINES = 62;
const FAMILY = 64;
/** Width to height of the whole map. */
const SHAPE = 1.8;
const PAD = 14;
/** More childless ones than this stand in a grid with one line to all of them. */
const COLUMN = 6;
/** Agents as dots, and as rows with their names. */
const DOT = 17;
const DOTS = 14;
const CHIP = { w: 212, h: 30 };
const HEAD = 62;

export interface Node { key: string; session: LineageSession | null; name: string; count: number; x: number; y: number; w: number; h: number; /** Whose grid it stands in. */ groupOf?: string }
/** A frame around many childless sessions that one session started. */
export interface Group { key: string; of: string; x: number; y: number; w: number; h: number }
export interface Edge { from: Node; to: Node | Group; weight: number }
interface Family { x: number; y: number; w: number; h: number }
export interface Plan { nodes: Node[]; groups: Group[]; edges: Edge[]; w: number; h: number }

/** How many columns make a grid of `n` cells about 1.6 times as wide as it is high. */
const columns = (n: number, w: number, h: number): number => Math.max(1, Math.round(Math.sqrt((n * h * 1.6) / w)));

function size(s: LineageSession | null, named: boolean): { w: number; h: number } {
  const n = s?.agents.length ?? 0;
  if (!n) return { w: NODE, h: HEIGHT };
  if (!named) return { w: NODE, h: HEAD + Math.ceil(n / DOTS) * DOT + 8 };
  const cols = columns(n, CHIP.w, CHIP.h);
  return { w: Math.max(NODE, cols * CHIP.w + 2 * PAD), h: HEAD + Math.ceil(n / cols) * CHIP.h + 12 };
}

/**
 * Families from left to right: whoever started a session is one column before it, level with its
 * first child. The families are then set in rows, the one that began last at the upper left. The order is that of the starts, because activity and costs change with every refresh.
 * `named` are the sessions whose agents are listed by name.
 */
export function layout(sessions: LineageSession[], named: ReadonlySet<string> = new Set()): Plan {
  const ids = new Set(sessions.map((s) => s.sessionId));
  const childrenOf = new Map<string, LineageSession[]>();
  const roots = new Map<string, { session: LineageSession | null; name: string; began: number }>();
  for (const s of sessions) {
    const began = s.startedAt ?? 0;
    const parent = s.parentId && ids.has(s.parentId) ? s.parentId : s.coordinatorId;
    if (!parent) {
      roots.set(s.sessionId, { session: s, name: s.title, began });
      continue;
    }
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), s]);
    if (parent === s.coordinatorId && !ids.has(parent)) {
      const known = roots.get(parent);
      roots.set(parent, { session: null, name: s.project?.name ?? known?.name ?? "A project", began: Math.min(began, known?.began ?? Infinity) });
    }
  }
  const plan: Plan = { nodes: [], groups: [], edges: [], w: 0, h: 0 };
  const placed = new Set<string>();
  const cost = (s: LineageSession): number => s.rollup.costUsd ?? 0;

  /** Places a session and all after it, and returns how much room they took. */
  const place = (key: string, session: LineageSession | null, name: string, x: number, y: number): { node: Node; w: number; h: number } => {
    placed.add(key);
    const children = (childrenOf.get(key) ?? []).filter((c) => !placed.has(c.sessionId)).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
    const own = size(session, named.has(key));
    const node: Node = { key, session, name, count: children.length, x, y, ...own };
    plan.nodes.push(node);
    let w = own.w;
    let down = y;
    const right = x + own.w + LINES;
    const add = (c: LineageSession): void => {
      if (placed.has(c.sessionId)) return;
      const at = place(c.sessionId, c, c.title, right, down);
      plan.edges.push({ from: node, to: at.node, weight: cost(c) });
      w = Math.max(w, own.w + LINES + at.w);
      down += at.h + GAP;
    };
    const single = children.filter((c) => !childrenOf.has(c.sessionId));
    children.filter((c) => childrenOf.has(c.sessionId)).forEach(add);
    if (single.length <= COLUMN) single.forEach(add);
    else {
      const cells = single.map((c) => ({ c, ...size(c, named.has(c.sessionId)) }));
      const cols = columns(cells.length, NODE + GAP, HEIGHT + GAP);
      const group: Group = { key: `${key}+`, of: key, x: right, y: down, w: 0, h: 0 };
      let top = down + PAD;
      for (let i = 0; i < cells.length; i += cols) {
        const row = cells.slice(i, i + cols);
        let left = right + PAD;
        for (const cell of row) {
          placed.add(cell.c.sessionId);
          plan.nodes.push({ key: cell.c.sessionId, session: cell.c, name: cell.c.title, count: 0, x: left, y: top, w: cell.w, h: cell.h, groupOf: key });
          left += cell.w + GAP;
        }
        group.w = Math.max(group.w, left - GAP + PAD - right);
        top += Math.max(...row.map((cell) => cell.h)) + GAP;
      }
      group.h = top - GAP + PAD - down;
      plan.groups.push(group);
      plan.edges.push({ from: node, to: group, weight: single.reduce((n, c) => n + cost(c), 0) });
      w = Math.max(w, own.w + LINES + group.w);
      down += group.h + GAP;
    }
    return { node, w, h: Math.max(own.h, down - GAP - y) };
  };

  // Each family is laid out at the origin, then moved to its place.
  const parts: { family: Family; nodes: Node[]; groups: Group[] }[] = [];
  const start = (key: string, session: LineageSession | null, name: string): void => {
    if (placed.has(key)) return;
    const [n, g] = [plan.nodes.length, plan.groups.length];
    const { w, h } = place(key, session, name, 0, 0);
    parts.push({ family: { x: 0, y: 0, w, h }, nodes: plan.nodes.slice(n), groups: plan.groups.slice(g) });
  };
  for (const [key, r] of [...roots].sort((a, b) => b[1].began - a[1].began)) start(key, r.session, r.name);
  // Links that go round in a circle have no root; show the sessions all the same.
  for (const s of sessions) start(s.sessionId, s, s.title);

  flow(parts.map((p) => p.family));
  for (const { family, nodes, groups } of parts) {
    for (const box of [...nodes, ...groups]) {
      box.x += family.x;
      box.y += family.y;
    }
    plan.w = Math.max(plan.w, family.x + family.w);
    plan.h = Math.max(plan.h, family.y + family.h);
  }
  return plan;
}

/** Sets the boxes in rows, in order, like words on a page. The rows are as wide as gives the whole about the shape of a screen. */
function flow(boxes: Family[]): void {
  const set = (wide: number): number => {
    let [x, y, high] = [0, 0, 0];
    for (const b of boxes) {
      if (x && x + b.w > wide) [x, y, high] = [0, y + high + FAMILY, 0];
      [b.x, b.y] = [x, y];
      x += b.w + FAMILY;
      high = Math.max(high, b.h);
    }
    return y + high;
  };
  const widest = Math.max(0, ...boxes.map((b) => b.w));
  let wide = widest;
  // In whole columns, so that a small change of the map seldom changes the width.
  while (set(wide) * SHAPE > wide) wide += NODE + LINES;
  set(wide);
}
