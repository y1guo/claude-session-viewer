import type { Config } from "../config.js";
import type { DB } from "../db.js";
import type { SetupItem, SetupResponse } from "../../shared/deep.js";
import { contextOf, copies, setupPrice, splitCost, sum, type CallDbRow } from "./calls.js";
import type { DeepDb } from "./store.js";

/** What was in the context before anyone said a word, and whether it was ever used. */
export function setupOf(db: DeepDb, index: DB, cfg: Config, from: number): SetupResponse {
  interface Acc { layer: SetupItem["layer"]; name: string; detail: string; tokens: number; weight: number; loaded: Set<number>; used: Set<number> | null; cost: number; children: Map<string, { tokens: number; weight: number; uses: number }> }
  const items = new Map<string, Acc>();
  const item = (id: string, layer: Acc["layer"], name: string, detail: string, tracked: boolean): Acc => {
    let a = items.get(id);
    if (!a) items.set(id, (a = { layer, name, detail, tokens: 0, weight: 0, loaded: new Set(), used: tracked ? new Set() : null, cost: 0, children: new Map() }));
    return a;
  };
  const rows = db.prepare("SELECT call.*, req.shape AS shape FROM call LEFT JOIN req ON req.file_id = call.file_id AND req.idx = call.req WHERE call.ts >= ? AND call.req IS NOT NULL ORDER BY call.file_id, call.seq").all(from) as (CallDbRow & { shape: string })[];
  const byFile = new Map<number, (CallDbRow & { shape: string })[]>();
  const copied = copies(db, index);
  for (const r of rows) if (!copied(r)) (byFile.get(r.file_id) ?? byFile.set(r.file_id, []).get(r.file_id)!).push(r);
  const shapeAt = db.prepare("SELECT sys, detail FROM shape WHERE file_id = ? AND hash = ?");
  const loadsAt = db.prepare("SELECT kind, name, chars, line FROM load WHERE file_id = ? ORDER BY line");
  const usesAt = db.prepare("SELECT name, COUNT(*) AS n FROM tool WHERE file_id = ? GROUP BY name");

  /** Running totals over the calls of a file: tokens per character, the same priced, and the count. */
  interface Run { tokens: number; cost: number; calls: number }
  for (const [fileId, calls] of byFile) {
    const uses = new Map((usesAt.all(fileId) as { name: string; n: number }[]).map((u) => [u.name, u.n]));
    const add = (a: Acc, size: number, r: Run): void => {
      a.tokens += size * r.tokens;
      a.cost += size * r.cost;
      a.weight += r.calls;
      a.loaded.add(fileId);
    };
    const byShape = new Map<string, Run>();
    const loads = loadsAt.all(fileId) as { kind: string; name: string; chars: number; line: number }[];
    const all: Run = { tokens: 0, cost: 0, calls: 0 };
    const live = new Map<string, { kind: string; name: string; chars: number; from: Run }>();
    const drop = (key: string): void => {
      const l = live.get(key);
      if (!l || all.calls === l.from.calls) return;
      const what = l.kind === "instructions" || l.kind === "nested_memory" ? "Instructions file" : l.kind === "mcp_instructions_delta" ? "Instructions from an MCP server" : l.kind === "invoked_skills" ? "Kept after a compaction" : "Listed by Claude Code";
      add(item(`load:${key}`, "rules", l.name, what, false), l.chars, { tokens: all.tokens - l.from.tokens, cost: all.cost - l.from.cost, calls: all.calls - l.from.calls });
    };
    let next = 0;
    for (const r of calls) {
      for (; next < loads.length && loads[next]!.line <= r.line; next++) {
        const key = `${loads[next]!.kind}:${loads[next]!.name}`;
        drop(key);
        live.set(key, { ...loads[next]!, from: { ...all } });
      }
      const sizes = JSON.parse(r.sizes) as number[];
      const chars = sum(sizes);
      if (!chars) continue;
      const perChar = contextOf(r) / chars;
      const split = splitCost(r, 0, cfg);
      const price = split ? setupPrice(r, split, (sizes[0]! + sizes[1]! + sizes[2]!) * perChar) : 0;
      const run = byShape.get(r.shape) ?? { tokens: 0, cost: 0, calls: 0 };
      byShape.set(r.shape, run);
      for (const t of [run, all]) {
        t.tokens += perChar;
        t.cost += perChar * price;
        t.calls++;
      }
    }
    for (const key of live.keys()) drop(key);
    for (const [hash, run] of byShape) {
      const shape = shapeAt.get(fileId, hash) as { sys: number; detail: string } | undefined;
      add(item("sys", "sys", "Claude Code’s instructions", "The system prompt", false), shape?.sys ?? 0, run);
      const servers = new Map<string, number>();
      for (const [name, size] of shape ? (JSON.parse(shape.detail) as [string, number][]) : []) {
        const server = /^mcp__(.+?)__/.exec(name)?.[1] ?? "";
        servers.set(server, (servers.get(server) ?? 0) + size);
        const a = item(`tools:${server}`, "tools", server || "Built-in tools", server ? "MCP server" : "Part of Claude Code", true);
        const child = a.children.get(name) ?? { tokens: 0, weight: 0, uses: 0 };
        child.tokens += size * run.tokens;
        child.weight += run.calls;
        a.children.set(name, child);
      }
      for (const [server, size] of servers) add(items.get(`tools:${server}`)!, size, run);
    }
    for (const a of items.values()) {
      if (!a.used) continue;
      for (const [name, child] of a.children) {
        const n = uses.get(name);
        if (n && a.loaded.has(fileId)) {
          child.uses += n;
          a.used.add(fileId);
        }
      }
    }
  }
  const out = [...items].map(([id, a]): SetupItem => ({
    id, layer: a.layer, name: a.name, detail: a.detail, tokens: Math.round(a.tokens / a.weight), calls: a.weight, loaded: a.loaded.size, used: a.used?.size ?? null, cost: cfg.showCost === false ? 0 : a.cost,
    ...(a.children.size ? { children: [...a.children].map(([name, k]) => ({ name, tokens: Math.round(k.tokens / k.weight), uses: k.uses })).sort((x, y) => y.tokens - x.tokens) } : {}),
  }));
  return { calls: sum([...byFile.values()].map((l) => l.length)), items: out.filter((i) => i.tokens >= 1).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens) };
}
