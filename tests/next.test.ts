import { describe, expect, it } from "vitest";
import type { LineageAgent, LineageSession, ModelUsage } from "../src/shared/types.js";
import { beside, fit, hold, zoomAt, type Camera } from "../src/next/camera.js";
import { layout } from "../src/next/layout.js";
import { totals } from "../src/next/Ran.js";
import { place } from "../src/next/place.js";

const row = (sessionId: string, over: Partial<LineageSession> = {}): LineageSession =>
  ({ sessionId, title: sessionId, parentId: null, coordinatorId: null, project: null, live: "ended", lastActivityAt: 1, agents: [], rollup: { costUsd: 1 }, ...over }) as unknown as LineageSession;
const keys = (l: ReturnType<typeof layout>): string[] => l.nodes.map((n) => n.key);

describe("the map", () => {
  it("puts a parent one column before its children, level with the first", () => {
    const { nodes, edges } = layout([row("p"), row("a", { parentId: "p" }), row("b", { parentId: "p" })]);
    const at = Object.fromEntries(nodes.map((n) => [n.key, n]));
    expect(at["p"]!.x).toBeLessThan(at["a"]!.x);
    expect(at["p"]!.y).toBe(at["a"]!.y);
    expect(at["b"]!.y).toBeGreaterThan(at["a"]!.y);
    expect(edges).toHaveLength(2);
  });

  it("puts many childless sessions into a grid with one line to it, and folds none away", () => {
    const rows = [row("p"), ...Array.from({ length: 10 }, (_, i) => row(`c${i}`, { parentId: "p" })), row("g", { parentId: "c8" })];
    const { nodes, groups, edges } = layout(rows);
    expect(nodes).toHaveLength(12);
    expect(groups).toMatchObject([{ of: "p" }]);
    expect(edges.map((e) => e.to.key).sort()).toEqual(["c8", "g", "p+"]);
  });

  it("keeps the order when sessions go on working or cost more", () => {
    const rows = ["a", "b", "c"].map((id, i) => row(id, { startedAt: i, lastActivityAt: 10 }));
    const after = rows.map((r, i) => ({ ...r, lastActivityAt: 20 - i, rollup: { ...r.rollup, costUsd: 9 - i } }));
    expect(layout(after).nodes.map((n) => [n.key, n.x, n.y])).toEqual(layout(rows).nodes.map((n) => [n.key, n.x, n.y]));
  });

  it("shows every session once, also when parents are missing or go round in a circle", () => {
    const rows = [row("orphan", { parentId: "gone" }), row("a", { parentId: "b" }), row("b", { parentId: "a" }), row("t", { coordinatorId: "project" })];
    expect(keys(layout(rows)).sort()).toEqual(["a", "b", "orphan", "t"]);
  });

  it("gives each tree a lane as wide as the room, in the order of the starts, with single sessions side by side between", () => {
    const at = (d: number): number => new Date(2026, 0, d, 12).getTime();
    const rows = [row("old", { startedAt: at(1) }), row("kid", { parentId: "old", startedAt: at(1) + 1 }), row("s1", { startedAt: at(2) }), row("s2", { startedAt: at(2) + 1 }), row("s3", { coordinatorId: "p", startedAt: at(2) + 2 }), row("new", { startedAt: at(3) }), row("child", { parentId: "new", startedAt: at(3) + 1 })];
    const plan = layout(rows, new Set(), 2400);
    expect(plan.families.map((f) => [f.key, f.loose, f.sessions])).toEqual([["new", false, 2], ["p", true, 3], ["old", false, 2]]);
    expect(plan.w).toBe(2400);
    expect(plan.families.every((f) => f.w === 2400)).toBe(true);
    const n = Object.fromEntries(plan.nodes.map((x) => [x.key, x]));
    expect(new Set([n["new"]!.x, n["s3"]!.x, n["old"]!.x]).size).toBe(1);
    expect([n["s3"]!.y, n["s2"]!.y]).toEqual([n["s1"]!.y, n["s1"]!.y]);
    expect(plan.rows.map((r) => r.day)).toEqual([true, true, true]);
  });

  it("lets no two nodes overlap, also when agents are listed by name", () => {
    const agents = Array.from({ length: 40 }, (_, i) => ({ agentId: `x${i}` })) as LineageAgent[];
    const rows = [row("p", { agents }), row("a", { parentId: "p" }), row("a1", { parentId: "a", agents }), ...Array.from({ length: 9 }, (_, i) => row(`c${i}`, { parentId: "p", agents: agents.slice(i * 4) })), row("q"), row("r", { agents }), ...Array.from({ length: 6 }, (_, i) => row(`s${i}`, { agents }))];
    for (const named of [[], ["p", "c2", "a1"], ["r", "s0", "s3"]]) {
      const { nodes, w } = layout(rows, new Set(named));
      expect(Math.max(...nodes.map((n) => n.x + n.w))).toBeLessThanOrEqual(w);
      const hits = nodes.flatMap((a, i) => nodes.slice(0, i).filter((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
      expect(hits).toEqual([]);
    }
  });
});

describe("the camera of the map", () => {
  it("puts a card next to its session, inside the room, and leaves it there while it fits", () => {
    const room = { x: 0, y: 0, w: 1000, h: 600 };
    const card = { w: 320, h: 200 };
    const at = (x: number, y: number, w = 100, had?: "left"): unknown => beside({ x, y, w, h: 50 }, card, room, had);
    expect(at(400, 100)).toEqual({ x: 512, y: 100, side: "right" });
    expect(at(800, 580)).toEqual({ x: 468, y: 400, side: "left" });
    expect(at(400, 100, 100, "left")).toEqual({ x: 68, y: 100, side: "left" });
    expect(at(100, 100, 800)).toEqual({ x: 100, y: 162, side: "below" });
    expect(at(700, 500, 250)).toMatchObject({ side: "left" });
    expect(at(50, 400, 900)).toEqual({ x: 50, y: 188, side: "above" });
    expect(beside(room, card, room)).toBeNull();
  });

  const view = { w: 1000, h: 600 };
  const on = (c: Camera, x: number, y: number): number[] => [x * c.z + c.x, y * c.z + c.y];

  it("zooms around the pointer, also at the limits", () => {
    for (const z of [0.001, 0.4, 100]) {
      const from = { x: -120, y: 60, z: 0.8 };
      const to = zoomAt(from, 300, 200, z);
      const under = [(300 - from.x) / from.z, (200 - from.y) / from.z] as const;
      expect(on(to, ...under)[0]).toBeCloseTo(300);
      expect(on(to, ...under)[1]).toBeCloseTo(200);
    }
  });

  it("fits a large map into the view and does not blow up a small one", () => {
    const c = fit({ x: 0, y: 0, w: 5000, h: 2000 }, view, 20);
    expect([...on(c, 0, 0), ...on(c, 5000, 2000)].every((v, i) => v >= 19 && v <= (i % 2 ? 581 : 981))).toBe(true);
    expect(fit({ x: 0, y: 0, w: 100, h: 50 }, view, 20).z).toBe(1);
  });

  it("cannot lose the map", () => {
    for (const far of [-1e6, 1e6]) {
      const c = hold({ x: far, y: far, z: 0.5 }, { w: 3000, h: 2000 }, view);
      expect(c.x).toBeLessThan(view.w);
      expect(c.x + 1500).toBeGreaterThan(0);
      expect(c.y).toBeLessThan(view.h);
      expect(c.y + 1000).toBeGreaterThan(0);
    }
  });
});

describe("an opened list", () => {
  const button = { top: 300, height: 40 };
  it("puts the chosen row over the button", () => {
    expect(place(button, 0, 4, 900)).toEqual({ top: 296, height: 168, scroll: 0 });
    expect(place(button, 3, 4, 900)).toEqual({ top: 176, height: 168, scroll: 0 });
  });

  it("is cut at the edge of the window and scrolled so that the row stays there", () => {
    const { top, height, scroll } = place(button, 20, 40, 900);
    expect([top, top + height]).toEqual([8, 892]);
    expect(top - scroll + 4 + 20 * 40).toBe(300);
  });

  it("opens downward when the top of the window would squeeze it", () => {
    const { top, height, scroll } = place({ top: 200, height: 40 }, 19, 20, 900);
    expect([top, top + height]).toEqual([244, 892]);
    expect(scroll).toBe(20 * 40 + 8 - height);
  });

  it("opens upward when only that side has the room", () => {
    expect(place({ top: 840, height: 40 }, 0, 4, 900)).toEqual({ top: 668, height: 168, scroll: 0 });
  });

  it("stays in the window, tall enough and with the chosen row in sight, from any place", () => {
    for (const screen of [300, 500, 900]) for (const count of [2, 9, 40]) for (let chosen = 0; chosen < count; chosen++) for (let y = 0; y <= screen - 40; y += 20) {
      const { top, height, scroll } = place({ top: y, height: 40 }, chosen, count, screen);
      const row = 4 + chosen * 40 - scroll;
      expect(top).toBeGreaterThanOrEqual(8);
      expect(top + height).toBeLessThanOrEqual(screen - 8);
      expect(height).toBeGreaterThanOrEqual(Math.min(count * 40 + 8, 120, screen - 16));
      expect(row >= 0 && row + 40 <= height).toBe(true);
    }
  });
});

describe("the models of a session", () => {
  const use = (model: string, effort: string | null, apiCalls: number, costUsd: number | null): ModelUsage => ({ model, effort, fast: false, apiCalls, costUsd });

  it("adds up each model and effort once, the dearest first and those without a price last", () => {
    const list = totals([use("a", "high", 3, 2), use("a", "low", 1, 0.5)], [{ usage: [use("a", "low", 4, 4)] }, { usage: [use("a", "low", 1, null), use("b", null, 9, null)] }]);
    expect(list.map((t) => [t.use.model, t.use.effort, t.calls, t.cost, t.itself, t.agents])).toEqual([["a", "low", 6, 4.5, true, 2], ["a", "high", 3, 2, true, 0], ["b", null, 9, null, false, 1]]);
  });
});
