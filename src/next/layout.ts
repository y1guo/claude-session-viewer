import type { LineageSession } from "../shared/types.js";

const NODE = 268;
const HEIGHT = 74;
const GAP = 14;
/** Room for the lines between a session and those it started. */
const LINES = 62;
/** Around a tree in its lane, between lanes, and between days. */
const SIDE = 26;
const LANE = 58;
const DAY = 130;
/** The least from one lane to the next, so that the names beside them do not touch when the map is small. */
const PITCH = 196;
/** Columns of single sessions that always fit. */
const LEAST = 6;
const PAD = 14;
/** More childless ones than this stand in a grid with one line to all of them. */
const COLUMN = 6;
/** Agents as dots, and as rows with their names. */
const DOT = 17;
const DOTS = 14;
const CHIP = { w: 212, h: 30 };
const HEAD = 62;

export interface Node { key: string; session: LineageSession | null; name: string; count: number; x: number; y: number; w: number; h: number; /** Whose grid it stands in. */ groupOf?: string; /** The project that started it, when it has no box. */ from?: string }
/** A frame around many childless sessions that one session started. */
export interface Group { key: string; of: string; x: number; y: number; w: number; h: number }
export interface Edge { from: Node; to: Node | Group; weight: number }
export interface Row { y: number; began: number; /** The first row of its day. */ day: boolean; /** When it was last active. */ last: number }
export interface Family { key: string; name: string; /** Single sessions, not a tree. */ loose: boolean; about?: string; sessions: number; agents: number; cost: number; began: number; last: number; x: number; y: number; w: number; h: number }
export interface Plan { nodes: Node[]; groups: Group[]; edges: Edge[]; families: Family[]; rows: Row[]; w: number; h: number }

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
 * Each family goes from left to right: whoever started a session is one column before it, level
 * with its first child. Families follow each other downward in the order of their starts, the
 * newest first, because activity and costs change with every refresh.
 * `named` are the sessions whose agents are listed by name. `room` is the width there is to fill.
 */
export function layout(sessions: LineageSession[], named: ReadonlySet<string> = new Set(), room = 0): Plan {
  const ids = new Set(sessions.map((s) => s.sessionId));
  const childrenOf = new Map<string, LineageSession[]>();
  const roots = new Map<string, { session: LineageSession | null; name: string; began: number }>();
  for (const s of sessions) {
    const began = s.startedAt ?? s.lastActivityAt ?? 0;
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
  const plan: Plan = { nodes: [], groups: [], edges: [], families: [], rows: [], w: 0, h: 0 };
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
  interface Part { family: Family; nodes: Node[]; groups: Group[] }
  const parts: Part[] = [];
  const start = (key: string, session: LineageSession | null, name: string, began: number): void => {
    if (placed.has(key)) return;
    const [n, g] = [plan.nodes.length, plan.groups.length];
    let { w, h } = place(key, session, name, 0, 0);
    let own = plan.nodes.slice(n);
    const of = own.flatMap((o) => o.session ?? []);
    const loose = of.length === 1;
    if (loose && own.length > 1) {
      // A project with one session here: the session says so itself, instead of a tree of two boxes.
      const one = own.find((o) => o.session)!;
      [one.x, one.y, one.from] = [0, 0, name];
      plan.nodes.splice(n, own.length, one);
      plan.edges = plan.edges.filter((e) => e.to !== one);
      own = [one];
      [w, h] = [one.w, one.h];
    }
    parts.push({ family: { key, name, loose, began, last: Math.max(...of.map((o) => o.lastActivityAt ?? 0)), sessions: of.length, agents: of.reduce((k, o) => k + o.agents.length, 0), cost: of.reduce((k, o) => k + cost(o), 0), x: 0, y: 0, w, h }, nodes: own, groups: plan.groups.slice(g) });
  };
  for (const [key, r] of [...roots].sort((a, b) => b[1].began - a[1].began)) start(key, r.session, r.name, r.began);
  // Links that go round in a circle have no root; show the sessions all the same.
  for (const s of sessions) start(s.sessionId, s, s.title, s.startedAt ?? s.lastActivityAt ?? 0);

  // Everything stands in one column in the order of its start. A tree has a lane to itself, with
  // its root at the left. Single sessions between two trees stand together in even columns.
  const inner = Math.max(LEAST * (NODE + GAP) - GAP, room - 2 * SIDE, ...parts.map((p) => p.family.w));
  const shift = (p: Part, x: number, y: number): void => {
    for (const box of [...p.nodes, ...p.groups]) {
      box.x += x;
      box.y += y;
    }
  };
  plan.w = inner + 2 * SIDE;
  let y = 0;
  let day = "";
  for (let i = 0; i < parts.length; ) {
    const { family } = parts[i]!;
    const today = dayOf(family.began);
    const fresh = today !== day;
    day = today;
    if (i) y = Math.max(y + (fresh ? DAY : LANE), plan.families.at(-1)!.y + PITCH);
    if (!family.loose) {
      plan.rows.push({ y, began: family.began, day: fresh, last: family.last });
      shift(parts[i]!, SIDE, y + SIDE);
      plan.families.push({ ...family, y, w: plan.w, h: family.h + 2 * SIDE });
      y += family.h + 2 * SIDE;
      i++;
      continue;
    }
    let end = i;
    while (end < parts.length && parts[end]!.family.loose && dayOf(parts[end]!.family.began) === today) end++;
    const run = parts.slice(i, end);
    const top = y;
    for (let k = 0; k < run.length; ) {
      const row: Part[] = [];
      let x = SIDE;
      if (k) y += GAP;
      // A box that lists its agents by name is wider than the others.
      while (k < run.length && (!row.length || x + run[k]!.family.w <= SIDE + inner)) {
        const p = run[k++]!;
        shift(p, x, y);
        x += p.family.w + GAP;
        row.push(p);
      }
      plan.rows.push({ y, began: row[0]!.family.began, day: fresh && row[0] === run[0], last: Math.max(...row.map((p) => p.family.last)) });
      y += Math.max(...row.map((p) => p.family.h));
    }
    const names = [...new Set(run.map((p) => p.nodes[0]!.name))];
    plan.families.push({ ...family, name: run.length === 1 ? names[0]! : `${run.length} single sessions`, about: run.length === 1 ? undefined : names.join(", "), agents: run.reduce((n, p) => n + p.family.agents, 0), cost: run.reduce((n, p) => n + p.family.cost, 0), sessions: run.length, y: top, w: plan.w, h: y - top });
    i = end;
  }
  plan.h = y;
  return plan;
}

const dayOf = (t: number): string => new Date(t).toDateString();
