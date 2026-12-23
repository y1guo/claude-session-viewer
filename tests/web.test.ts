import { describe, expect, it } from "vitest";
import type { LineageSession } from "../src/shared/types.js";
import { buildForest, buildMap, foldRepeats, layoutTree, pathTo, sections } from "../src/web/tree.js";
import { DEFAULTS, parseUrl, toUrl } from "../src/web/url.js";

const now = new Date(2026, 5, 15, 12).getTime();
const row = (sessionId: string, over: Partial<LineageSession> = {}): LineageSession =>
  ({ sessionId, title: sessionId, projectGroup: "demo", parentId: null, coordinatorId: null, project: null, live: "ended", startedAt: now, lastActivityAt: now, agents: [], ...over }) as LineageSession;
const ids = (nodes: { row: { sessionId: string } }[]) => nodes.map((n) => n.row.sessionId);

describe("buildForest", () => {
  it("nests children, marks parents the filter left out, and carries the newest activity up", () => {
    const [root] = buildForest([row("child", { parentId: "p" })], [row("p", { lastActivityAt: 1 })]);
    expect(root).toMatchObject({ outside: true, latest: now });
    expect(ids(root!.children)).toEqual(["child"]);
  });

  it("keeps every session when parents are missing or form a cycle", () => {
    const roots = buildForest([row("orphan", { parentId: "gone" }), row("a", { parentId: "b" }), row("b", { parentId: "a" }), row("c", { parentId: "a" })]);
    expect(ids(roots)).toEqual(["orphan", "a", "b"]);
    expect(ids(roots[1]!.children)).toEqual(["c"]);
  });
});

describe("foldRepeats", () => {
  it("folds three or more same-named siblings, never an open one", () => {
    const same = ["1", "2", "3"].map((id) => row(id, { title: "Check run" }));
    const items = foldRepeats(buildForest([row("x"), ...same, row("4", { title: "Check run", live: "busy" })]));
    expect(items.map((i) => (i.kind === "run" ? i.nodes.length : i.node.row.sessionId))).toEqual(["x", 3, "4"]);
    expect(foldRepeats(buildForest(same.slice(1)))).toHaveLength(2);
    // The key outlives a new member, or an opened run would close on refresh.
    const key = (rows: LineageSession[]) => foldRepeats(buildForest(rows)).find((i) => i.kind === "run")?.key;
    expect(key([row("0", { title: "Check run" }), ...same])).toBe(key(same));
  });
});

describe("sections", () => {
  it("puts open families first, then days", () => {
    const day = 86_400_000;
    const roots = buildForest([row("today"), row("old", { lastActivityAt: now - day }), row("open", { live: "idle", lastActivityAt: now - 5 * day })]);
    expect(sections(roots, now).map((s) => [s.label, ids(s.nodes)])).toEqual([["Open now", ["open"]], ["Today", ["today"]], ["Yesterday", ["old"]]]);
  });
});

describe("map", () => {
  const agent = (agentId: string, parentAgentId: string | null = null) => ({ agentId, parentAgentId, agentType: "Explore", description: null, startedAt: 1, lastActivityAt: 2, apiCalls: 1, costUsd: null });
  const data = [
    row("lead", { agents: [agent("a1"), agent("a2", "a1")] }),
    row("worker", { parentId: "lead", startedAt: now + 1 }),
    row("thread", { coordinatorId: "c1", project: { id: "p1", name: "Site" } }),
    row("thread2", { coordinatorId: "c2", project: { id: "p1", name: "Site" } }),
    row("solo", { agents: [agent("a3")] }),
  ];

  it("gathers threads under their project and hides subagent-only sessions unless asked", () => {
    expect(buildMap(data, false).map((n) => n.id).sort()).toEqual(["lead", "p1"]);
    expect(buildMap(data, true).map((n) => n.id).sort()).toEqual(["lead", "p1", "solo"]);
  });

  it("puts a parent on its first child's row, and opens folded nodes on request", () => {
    const lead = buildMap(data, false).find((n) => n.id === "lead")!;
    const at = (toggled: string[]) => layoutTree(lead, new Map(toggled.map((id) => [id, true]))).placed.map((p) => [p.node.id, p.depth, p.row]);
    expect(at([])).toEqual([["lead", 0, 0], ["lead/agents", 1, 0], ["worker", 1, 1]]);
    expect(at(["lead/agents"])).toEqual([["lead", 0, 0], ["lead/agents", 1, 0], ["lead/a1", 2, 0], ["lead/a2", 3, 0], ["worker", 1, 1]]);
  });
});

describe("map edge cases", () => {
  it("joins sessions whose parent has no transcript here, and finds one inside a fold", () => {
    const trees = buildMap(["1", "2", "3"].map((id) => row(id, { title: "Check run", parentId: "gone" })), false);
    expect(trees).toMatchObject([{ id: "gone", kind: "missing", children: [{ kind: "run" }] }]);
    expect(pathTo(trees[0]!, "2")!.map((n) => n.kind)).toEqual(["missing", "run"]);
    expect(pathTo(trees[0]!, "other")).toBeNull();
  });
});

describe("url", () => {
  it("round-trips a view and keeps defaults out of the address", () => {
    const s = { ...DEFAULTS, view: "map" as const, group: "acme/web & co", session: "s-1", dir: "asc" as const };
    const u = new URL(toUrl(s), "http://localhost");
    expect(parseUrl(u.pathname, u.search)).toEqual(s);
    expect(toUrl(DEFAULTS)).toBe("/");
  });
});
