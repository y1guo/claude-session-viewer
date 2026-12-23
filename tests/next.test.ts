import { describe, expect, it } from "vitest";
import type { LineageSession } from "../src/shared/types.js";
import { layout } from "../src/next/layout.js";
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

  it("folds many children into one node that says how many, and opens them again", () => {
    const rows = [row("p"), ...Array.from({ length: 10 }, (_, i) => row(`c${i}`, { parentId: "p" }))];
    const folded = layout(rows);
    const more = folded.nodes.find((n) => n.fold)!;
    expect(folded.nodes.filter((n) => n.session).length - 1 + more.fold!.count).toBe(10);
    expect(layout(rows, new Set(["p"])).nodes.filter((n) => n.session)).toHaveLength(11);
  });

  it("never folds away a session that started others", () => {
    const rows = [row("p"), ...Array.from({ length: 9 }, (_, i) => row(`c${i}`, { parentId: "p" })), row("g", { parentId: "c8" })];
    expect(keys(layout(rows))).toEqual(expect.arrayContaining(["c8", "g"]));
  });

  it("shows every session once, also when parents are missing or go round in a circle", () => {
    const rows = [row("orphan", { parentId: "gone" }), row("a", { parentId: "b" }), row("b", { parentId: "a" }), row("t", { coordinatorId: "project" })];
    expect(keys(layout(rows)).sort()).toEqual(["a", "b", "orphan", "project", "t"]);
  });

  it("gives no two nodes the same place", () => {
    const rows = [row("p"), row("a", { parentId: "p" }), row("a1", { parentId: "a" }), row("a2", { parentId: "a" }), row("b", { parentId: "p" }), row("q")];
    const places = layout(rows).nodes.map((n) => `${n.x},${n.y}`);
    expect(new Set(places).size).toBe(places.length);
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
