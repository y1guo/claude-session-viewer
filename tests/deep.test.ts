import { appendFileSync, chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { openDb, type DB } from "../src/server/db.js";
import type { Deep } from "../src/server/deep/client.js";
import { nextList, TranscriptParser } from "../src/server/deep/parser.js";
import { createDeepRoutes } from "../src/server/deep/routes.js";
import { scanFile } from "../src/server/deep/search.js";
import { redoOf } from "../src/server/deep/calls.js";
import { DeepIndexer, lineFinder, openDeepDb, type DeepDb } from "../src/server/deep/store.js";
import { costOf } from "../src/server/pricing.js";
import type { ContextResponse, DaysResponse, LinesResponse, MetricsResponse, ReplayResponse, SetupResponse, ShapesResponse, SpendResponse } from "../src/shared/deep.js";
import { Transcript } from "./transcript.js";

const T0 = Date.UTC(2026, 0, 5, 9);
const MIN = 60_000;
const vars = process.env;
let root: string;
let index: DB;
let db: DeepDb;
let indexer: DeepIndexer;
let app: ReturnType<typeof createDeepRoutes>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-deep-"));
  // Keep the test off the developer's own ~/.claude and ~/.config.
  vars["CLAUDE_DIR"] = join(root, "claude");
  vars["CSV_CONFIG"] = join(root, "config.json");
  index = openDb(join(root, "index.db"));
  db = openDeepDb(join(root, "deep.db"));
  indexer = new DeepIndexer(db);
  const deep: Deep = {
    db: () => db,
    progress: () => ({ done: 1, total: 1 }),
    stopped: () => false,
    sync: async (targets) => targets.forEach((t) => indexer.sync(t)),
    search: async () => true,
    close: () => undefined,
  };
  app = createDeepRoutes(index, deep);
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  index.close();
  rmSync(root, { recursive: true, force: true });
  delete vars["CLAUDE_DIR"];
  delete vars["CSV_CONFIG"];
});

const path = (name: string): string => join(root, "claude", "projects", "-work-shop", `${name}.jsonl`);
const sync = (p: string, sessionId: string): boolean => {
  const { size, mtimeMs } = statSync(p);
  return indexer.sync({ path: p, size, mtime: Math.floor(mtimeMs), sessionId, agentId: null });
};
const parse = (t: Transcript): ReturnType<TranscriptParser["read"]> => new TranscriptParser(t.path).read(statSync(t.path).size);
const get = async <T>(url: string): Promise<T> => {
  const res = await app.request(url);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

/** A prompt, a tool call and its result, an answer, one more after a long pause, and a compaction. */
function shop(id = "s1"): Transcript {
  const t = new Transcript(path(id), id);
  t.setup("You are a coding agent.".repeat(40), [{ name: "Read", description: "x".repeat(300) }, { name: "mcp__maps__find", description: "y".repeat(900) }]);
  t.prompt("Fix the basket total", T0);
  t.reply({ id: `${id}-m1`, at: T0 + MIN, write: 30_000, output: 200, blocks: [{ type: "text", text: "I will look at the basket." }, { type: "tool_use", id: `${id}-t1`, name: "Read", input: { file_path: "/work/shop/basket.ts" } }] });
  t.result(`${id}-t1`, "export const total = 1;\n".repeat(200), T0 + 2 * MIN);
  t.reply({ id: `${id}-m2`, at: T0 + 3 * MIN, read: 30_000, write: 2_000, output: 100, blocks: [{ type: "text", text: "Found it." }] });
  t.prompt("Go on", T0 + 120 * MIN);
  t.reply({ id: `${id}-m3`, at: T0 + 121 * MIN, write: 33_000, output: 100, blocks: [{ type: "text", text: "Done." }] });
  t.compact("The basket total was fixed.", T0 + 122 * MIN);
  t.reply({ id: `${id}-m4`, at: T0 + 123 * MIN, write: 9_000, output: 50, blocks: [{ type: "text", text: "Ready." }] });
  return t;
}

describe("reading a transcript", () => {
  it("counts a reply written over several lines once, and names why the cache was lost", () => {
    const calls = [...parse(shop()).calls];
    expect(calls.map((c) => c.cause)).toEqual([null, null, "hour", "compact"]);
    expect(calls[2]!.gap).toBeGreaterThan(60 * MIN);
    expect(calls[0]!.lastLine).toBe(calls[0]!.line + 1);
  });

  it("finds every message of a request, also one built from several lines", () => {
    const reqs = [...parse(shop()).reqs];
    expect(reqs).toHaveLength(4);
    expect(reqs.flatMap((r) => r.tail).every((index) => index >= 0)).toBe(true);
  });

  it("counts a row that was written twice once, but lists both lines", () => {
    const t = shop();
    const once = parse(t);
    appendFileSync(t.path, `${readFileSync(t.path, "utf8").split("\n").find((l) => l.includes("Go on"))!}\n`);
    const twice = parse(t);
    expect(twice.events).toEqual(once.events);
    expect(twice.lines).toHaveLength(once.lines.length + 1);
  });

  it("does not take messages from Claude Code for prompts", () => {
    const t = new Transcript(path("auto"), "auto");
    t.prompt("Really mine", T0);
    t.prompt("A task ended", T0, { origin: { kind: "task-notification" } });
    t.prompt("Injected", T0, { isMeta: true });
    t.prompt("From the program", T0, { promptSource: "system" });
    expect(parse(t).events.map((e) => e.kind)).toEqual(["prompt", "auto", "auto", "auto"]);
  });

  it("stores the same rows when it is read while it grows", () => {
    const whole = shop("whole").path;
    const grown = path("grown");
    const text = readFileSync(whole);
    for (let at = 0; at < text.length; at += 1_777) {
      appendFileSync(grown, text.subarray(at, at + 1_777));
      sync(grown, "whole");
    }
    sync(whole, "whole");
    for (const table of ["shape", "line", "msg", "req", "call", "tool", "event", "load"]) {
      const rows = (file: string): string[] =>
        (db.prepare(`SELECT ${table}.* FROM ${table} JOIN file ON file.id = file_id WHERE path = ?`).all(file) as Record<string, unknown>[])
          .map((r) => JSON.stringify({ ...r, file_id: 0 }))
          .sort();
      expect(rows(grown), table).toEqual(rows(whole));
    }
  });

  it("marks a line that is not a record and goes on", () => {
    const t = shop();
    appendFileSync(t.path, "{ broken\nnull\n");
    t.row({ type: "attachment" });
    t.row({ type: "last-prompt" });
    const read = parse(t);
    expect(read.lines.slice(-4).map((l) => l.kind)).toEqual(["unreadable", "unreadable", "attachment", "last-prompt"]);
    expect([...read.calls]).toHaveLength(4);
  });

  it("takes a request that was written twice once", () => {
    const t = shop();
    const twice = readFileSync(t.path, "utf8").split("\n").flatMap((l) => (l.includes('"api-request"') ? [l, l] : [l])).join("\n");
    writeFileSync(t.path, twice);
    expect(sync(t.path, "s1")).toBe(true);
    expect(db.prepare("SELECT COUNT(*) FROM req").pluck().get()).toBe(4);
  });

  it("tries a file again after the disk refused it, though the file did not change", () => {
    const p = shop().path;
    chmodSync(p, 0o000);
    expect(() => sync(p, "s1")).toThrow("EACCES");
    chmodSync(p, 0o600);
    // Not at once: with a full disk, every try would read every file for nothing.
    expect(sync(p, "s1")).toBe(false);
    vi.setSystemTime(Date.now() + 6 * MIN);
    expect(sync(p, "s1")).toBe(true);
    expect(db.prepare("SELECT COUNT(*) FROM call").pluck().get()).toBe(4);
  });

  it("starts over when a file was replaced by a longer one", () => {
    const p = shop().path;
    sync(p, "s1");
    const other = shop("other");
    other.prompt("One more, so that it is longer", T0 + 130 * MIN);
    copyFileSync(other.path, p);
    appendFileSync(p, `${JSON.stringify({ type: "last-prompt" })}\n`);
    sync(p, "s1");
    expect(db.prepare("SELECT message_id FROM call ORDER BY seq").pluck().all()).toEqual(["other-m1", "other-m2", "other-m3", "other-m4"]);
  });

  it("finds the line at a byte, past blank lines", () => {
    const t = new Transcript(path("blank"), "blank");
    t.row({ type: "a" });
    appendFileSync(t.path, "\n\n\n");
    t.row({ type: "b" });
    t.row({ type: "c" });
    sync(t.path, "blank");
    const find = lineFinder(db);
    const at = (kind: string): number => readFileSync(t.path, "utf8").indexOf(`{"type":"${kind}"`);
    expect(["a", "b", "c"].map((k) => find(1, at(k) + 3))).toMatchObject([{ n: 0, kind: "a" }, { n: 4, kind: "b" }, { n: 5, kind: "c" }]);
  });

  it("keeps the place of messages that are not in the transcript, and counts them once", () => {
    const first = nextList([], 40, [0]);
    const third = nextList(nextList(first, 41, [1]), 42, [2]);
    expect(third).toHaveLength(43);
    expect(third.filter((m) => m < 0)).toHaveLength(40);
    expect(nextList(third, 10, [3])).toEqual([...Array<number>(10).fill(-1), 3]);
  });

  it("counts as sent again only what the cache had lost", () => {
    const call = { cause: "other", input: 0, read: 10_000, w5: 0, w1h: 45_000 } as const;
    expect(redoOf(call, 50_000)).toBe(40_000);
    expect(redoOf({ ...call, w1h: 5_000 }, 50_000)).toBe(5_000);
    expect(redoOf({ ...call, cause: "compact" }, 50_000)).toBe(0);
  });
});

describe("the API", () => {
  it("shows exactly the messages a call was sent, with the tokens adding up", async () => {
    sync(shop().path, "s1");
    const { file, calls } = await get<ReplayResponse>("/api/next/replay/s1");
    expect(calls).toHaveLength(4);
    const c = await get<ContextResponse>(`/api/next/context/${file.id}/1`);
    expect(c.missing).toBe(0);
    expect(c.messages).toBe(3);
    expect(c.parts.map((p) => p.type)).toEqual(["system", "tool", "tool", "text", "text", "tool_use", "tool_result"]);
    expect(Math.abs(c.parts.reduce((n, p) => n + p.tokens, 0) - 32_000)).toBeLessThan(c.parts.length);
    const after = await get<ContextResponse>(`/api/next/context/${file.id}/3`);
    expect(after.parts.at(-1)!.type).toBe("summary");
  });

  it("splits the cost without losing any of it, and counts a copied call once", async () => {
    copyFileSync(shop().path, path("fork"));
    sync(path("s1"), "s1");
    sync(path("fork"), "fork");
    const spend = await get<SpendResponse>("/api/next/spend?from=1");
    const usage = [[0, 30_000, 200], [30_000, 2_000, 100], [0, 33_000, 100], [0, 9_000, 50]] as const;
    const want = usage.reduce((n, [cacheRead, cacheCreation1h, outputTokens]) =>
      n + costOf({ model: "claude-opus-5", inputTokens: 0, cacheRead, cacheCreation5m: 0, cacheCreation1h, outputTokens, speed: null, inferenceGeo: null, webSearchRequests: 0 }, loadConfig())!, 0);
    expect(want).toBeGreaterThan(0);
    expect(spend.calls).toBe(4);
    expect(spend.total.reduce((a, b) => a + b, 0)).toBeCloseTo(want, 8);
    expect(spend.rebuilds.map((r) => r.tokens)).toEqual([32_000]);
    expect(spend.tools).toMatchObject([{ name: "Read", calls: 1 }]);
  });

  it("limits the spend to one session or one agent", async () => {
    sync(shop().path, "s1");
    sync(shop("s2").path, "s2");
    const all = await get<SpendResponse>("/api/next/spend?from=1");
    const one = await get<SpendResponse>("/api/next/spend?session=s2");
    expect([all.calls, one.calls]).toEqual([8, 4]);
    expect(one.sessions.map((x) => x.sessionId)).toEqual(["s2"]);
    expect(one.tools).toMatchObject([{ name: "Read", calls: 1 }]);
    expect((await get<SpendResponse>("/api/next/spend?session=s2&agent=none")).calls).toBe(0);
  });

  it("sums up each session for the list, in step with the spend page", async () => {
    copyFileSync(shop().path, path("fork"));
    sync(path("s1"), "s1");
    sync(path("fork"), "fork");
    const spend = await get<SpendResponse>("/api/next/spend?from=1");
    const metrics = await get<MetricsResponse>("/api/next/metrics");
    expect(Object.keys(metrics)).toEqual(["s1"]);
    expect(metrics["s1"]).toMatchObject({ compactions: 1, sent: 104_000, read: 30_000, again: 32_000 });
    expect(metrics["s1"]!.lost).toBeCloseTo(spend.total[3], 10);
    expect(spend.total[3]).toBeGreaterThan(0);
  });

  it("gives a copied call to the session that the first index chose", async () => {
    writeFileSync(path("fork"), readFileSync(shop().path, "utf8").replaceAll('"sessionId":"s1"', '"sessionId":"fork"'));
    sync(path("s1"), "s1");
    sync(path("fork"), "fork");
    const owner = async (): Promise<string[]> => (await get<SpendResponse>("/api/next/spend?from=1")).sessions.map((x) => x.sessionId);
    expect(await owner()).toEqual(["s1"]);
    const columns = (index.pragma("table_info(request)") as { name: string; notnull: number; dflt_value: unknown; type: string }[]).filter((c) => c.notnull && c.dflt_value === null && !["message_id", "source_file"].includes(c.name));
    const add = index.prepare(`INSERT INTO request (message_id, source_file${columns.map((c) => `, ${c.name}`).join("")}) VALUES (?, ?${", ?".repeat(columns.length)})`);
    for (const n of [1, 2, 3, 4]) add.run(`s1-m${n}`, path("fork"), ...columns.map((c) => (c.type === "TEXT" ? "x" : 0)));
    expect(await owner()).toEqual(["fork"]);
  });

  it("counts what a result cost to carry only up to the end of the range", async () => {
    const t = new Transcript(path("carry"), "carry");
    t.prompt("Look", T0);
    t.reply({ id: "c1", at: T0 + MIN, write: 30_000, blocks: [{ type: "tool_use", id: "c-t1", name: "Read", input: {} }] });
    t.result("c-t1", "x".repeat(40_000), T0 + 2 * MIN);
    for (const n of [3, 4, 5, 6]) t.reply({ id: `c${n}`, at: T0 + n * MIN, read: 30_000, write: 1_000, blocks: [{ type: "text", text: "On it." }] });
    sync(t.path, "carry");
    const carried = async (to: number): Promise<number> => (await get<SpendResponse>(`/api/next/spend?from=1&to=${to}`)).results[0]!.carried;
    expect(await carried(T0 + 60 * MIN)).toBe(3);
    expect(await carried(T0 + 4.5 * MIN)).toBe(1);
  });

  it("counts calls by the quarter of an hour, a copied one once", async () => {
    const now = new Date().setHours(0, 5, 0, 0);
    const t = new Transcript(path("today"), "today");
    t.prompt("Hello", now);
    t.reply({ id: "d1", at: now, write: 1_000, blocks: [{ type: "text", text: "Hi." }] });
    copyFileSync(t.path, path("copy"));
    sync(t.path, "today");
    sync(path("copy"), "copy");
    const { days } = await get<DaysResponse>("/api/next/days?days=3");
    expect(days).toHaveLength(3);
    expect(days.at(-1)!.calls[0]).toBe(1);
    expect(days.flatMap((d) => d.calls).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("hides cost everywhere when it is switched off", async () => {
    appendFileSync(vars["CSV_CONFIG"]!, JSON.stringify({ showCost: false }));
    sync(shop().path, "s1");
    expect((await app.request("/api/next/spend?from=1")).status).toBe(404);
    expect((await get<ReplayResponse>("/api/next/replay/s1")).calls.every((c) => c.cost === null)).toBe(true);
    expect((await get<SetupResponse>("/api/next/setup?from=1")).items.every((i) => i.cost === 0)).toBe(true);
    expect((await get<MetricsResponse>("/api/next/metrics"))["s1"]).toMatchObject({ again: 32_000, lost: null });
  });

  it("fills a normal row where sessions are usually compacted", async () => {
    const scale = async (): Promise<ShapesResponse["scale"]> => (await get<ShapesResponse>("/api/next/shapes")).scale;
    sync(shop().path, "s1");
    expect(await scale()).toEqual({ full: 33_000, from: "largest" });
    writeFileSync(join(root, "claude", "settings.json"), JSON.stringify({ autoCompactWindow: 300_000 }));
    expect(await scale()).toEqual({ full: 267_000, from: "setting" });
    expect((await get<ReplayResponse>("/api/next/replay/s1")).scale).toEqual({ full: 267_000, from: "setting" });

    const t = new Transcript(path("long"), "long");
    let n = 0;
    const fill = (context: number, trigger = "auto"): void => {
      t.reply({ id: `l${n}`, at: T0 + ++n * MIN, write: context, blocks: [{ type: "text", text: "On it." }] });
      t.row({ type: "system", subtype: "compact_boundary", sessionId: "long", uuid: `b${n}`, timestamp: new Date(T0 + n * MIN + 1_000).toISOString(), compactMetadata: { trigger } });
    };
    const compact = async (...at: number[]): Promise<ShapesResponse["scale"]> => {
      at.forEach((c) => fill(c));
      t.reply({ id: `l${n}`, at: T0 + ++n * MIN, write: 20_000, blocks: [{ type: "text", text: "On it." }] });
      sync(t.path, "long");
      return scale();
    };
    fill(230_000, "manual");
    expect(await compact(650_000, 216_000, 218_000, 215_000, 217_000, 216_000)).toEqual({ full: 218_000, from: "compactions" });
    expect(await compact(266_000, 267_000, 265_000)).toEqual({ full: 218_000, from: "compactions" });
    expect(await compact(264_000, 266_500)).toEqual({ full: 267_000, from: "compactions" });
  });

  it("does not price rebuilding when a price is unknown", async () => {
    const t = new Transcript(path("odd"), "odd");
    for (const n of [1, 2]) t.reply({ id: `o${n}`, at: T0 + n * 120 * MIN, model: "some-model", write: 40_000, blocks: [{ type: "text", text: "On it." }] });
    sync(t.path, "odd");
    expect((await get<MetricsResponse>("/api/next/metrics"))["odd"]).toMatchObject({ again: 40_000, lost: null });
  });

  it("says which tools were loaded and never used", async () => {
    sync(shop().path, "s1");
    const { items, calls } = await get<SetupResponse>("/api/next/setup?from=1");
    expect(calls).toBe(4);
    expect(items.find((i) => i.id === "tools:maps")).toMatchObject({ loaded: 1, used: 0, calls: 4 });
    expect(items.find((i) => i.id === "tools:")).toMatchObject({ used: 1 });
  });

  it("returns a line as it was written", async () => {
    const t = shop();
    sync(t.path, "s1");
    const { file } = await get<ReplayResponse>("/api/next/replay/s1");
    const written = readFileSync(t.path, "utf8").split("\n");
    expect((await get<LinesResponse>(`/api/next/lines/${file.id}`)).n).toHaveLength(written.length - 1);
    expect(await (await app.request(`/api/next/raw/${file.id}/2`)).text()).toBe(written[2]);
  });

  it("forgets a transcript that was deleted", () => {
    sync(shop().path, "s1");
    expect(indexer.prune(new Set())).toBe(1);
    expect(db.prepare("SELECT COUNT(*) FROM call").pluck().get()).toBe(0);
  });
});

describe("search", () => {
  it("finds text in any language, once per line, and never reads it as a pattern", () => {
    const t = new Transcript(path("find"), "find");
    t.prompt('Prix: 5 € (net), 价格 and a "quote"', T0);
    t.prompt("nothing here", T0);
    const find = (q: string): string[] => [...scanFile(t.path, statSync(t.path).size, q)].map((m) => m.match);
    expect(find("价格")).toEqual(["价格"]);
    expect(find("€ (NET)")).toEqual(["€ (net)"]);
    expect(find('"quote"')).toHaveLength(1);
    expect(find("n.thing")).toEqual([]);
  });
});
