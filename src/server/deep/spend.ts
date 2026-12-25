import type { Config } from "../config.js";
import type { DB } from "../db.js";
import type { CauseSplit, SpendResponse } from "../../shared/deep.js";
import { addSplit, contextOf, copies, localDay, redoOf, setupPrice, splitCost, sum, type CallDbRow, type FileRow } from "./calls.js";
import type { DeepDb } from "./store.js";

/** What the calls between two moments cost, and what each amount went to. In all sessions, or in one with its agents, or in one agent. */
export function spendOf(db: DeepDb, index: DB, cfg: Config, from: number, to: number, only?: { session: string; agent?: string }): SpendResponse {
  const files = new Map((db.prepare("SELECT * FROM file").all() as FileRow[]).filter((f) => !only || (f.session_id === only.session && (!only.agent || f.agent_id === only.agent))).map((f) => [f.id, f]));
  const total: CauseSplit = [0, 0, 0, 0];
  const days = new Map<number, { day: number; cost: CauseSplit; calls: number }>();
  const sessions = new Map<string, SpendResponse["sessions"][number]>();
  const models = new Map<string, { model: string; cost: CauseSplit; calls: number }>();
  const rebuilds: SpendResponse["rebuilds"] = [];
  const results: SpendResponse["results"] = [];
  const tools = new Map<string, SpendResponse["tools"][number]>();
  const copied = copies(db, index);
  let calls = 0;
  let unpriced = 0;
  let setup = 0;

  const byFile = new Map<number, CallDbRow[]>();
  // A file is read whole when any of its calls is in range: a call's cause needs the one before it.
  const inRange = "SELECT DISTINCT file_id FROM call WHERE ts BETWEEN ? AND ?";
  const wanted = only ? `${inRange} AND file_id IN (SELECT id FROM file WHERE session_id = ?)` : inRange;
  for (const r of db.prepare(`SELECT * FROM call WHERE file_id IN (${wanted}) ORDER BY file_id, seq`).all(from, to, ...(only ? [only.session] : [])) as CallDbRow[]) {
    const list = byFile.get(r.file_id);
    if (list) list.push(r);
    else byFile.set(r.file_id, [r]);
  }
  const toolsOf = db.prepare("SELECT name, label, seq, start, end, error, tokens FROM tool WHERE file_id = ? ORDER BY line");
  for (const [fileId, rows] of byFile) {
    const file = files.get(fileId);
    if (!file) continue;
    /** Totals over the calls before i, up to the end of the range: the price of reading one token again, and their number. */
    const readUpTo: number[] = [0];
    const callsUpTo: number[] = [0];
    const segmentEnd: number[] = [];
    let before = 0;
    rows.forEach((r, i) => {
      const context = contextOf(r);
      const redo = redoOf(r, before);
      before = context;
      const split = splitCost(r, redo, cfg);
      const counts = r.ts <= to;
      readUpTo.push(readUpTo[i]! + (counts && split && r.read ? split[0] / r.read : 0));
      callsUpTo.push(callsUpTo[i]! + (counts ? 1 : 0));
      if (r.ts < from || r.ts > to || r.ts <= 0) return;
      if (copied(r)) return;
      calls++;
      if (!split) {
        unpriced++;
        return;
      }
      addSplit(total, split);
      const key = localDay(r.ts);
      const day = days.get(key) ?? { day: key, cost: [0, 0, 0, 0], calls: 0 };
      addSplit(day.cost, split);
      day.calls++;
      days.set(key, day);
      const s = sessions.get(file.session_id) ?? { sessionId: file.session_id, cost: [0, 0, 0, 0] };
      addSplit(s.cost, split);
      sessions.set(file.session_id, s);
      const name = r.model ?? "unknown";
      const model = models.get(name) ?? { model: name, cost: [0, 0, 0, 0], calls: 0 };
      addSplit(model.cost, split);
      model.calls++;
      models.set(name, model);
      const sizes = JSON.parse(r.sizes) as number[];
      const all = sum(sizes);
      if (all) {
        const front = (contextOf(r) * (sizes[0]! + sizes[1]! + sizes[2]!)) / all;
        setup += front * setupPrice(r, split, front);
      }
      if (redo) rebuilds.push({ sessionId: file.session_id, agentId: file.agent_id, seq: r.seq, ts: r.ts, cause: r.cause!, gap: r.gap, tokens: redo, cost: split[3] });
    });
    for (let i = rows.length - 1, end = rows.length; i >= 0; i--) {
      segmentEnd[i] = end;
      if (rows[i]!.cause === "compact") end = i;
    }
    for (const t of toolsOf.all(fileId) as { name: string; label: string; seq: number; start: number; end: number | null; error: number; tokens: number | null }[]) {
      const asker = rows[t.seq];
      if (t.start < from || t.start > to || (asker && copied(asker))) continue;
      const row = tools.get(t.name) ?? { name: t.name, calls: 0, errors: 0, ms: 0, tokens: 0, carry: 0 };
      row.calls++;
      row.errors += t.error;
      row.ms += t.end === null ? 0 : Math.max(0, t.end - t.start);
      const tokens = t.tokens ?? 0;
      row.tokens += tokens;
      // Taken in by the call after the one that asked for it, then re-read until a compaction.
      const first = t.seq + 1;
      if (tokens && first < rows.length) {
        const last = segmentEnd[first]!;
        const again = Math.min(first + 1, last);
        const cost = tokens * (readUpTo[last]! - readUpTo[again]!);
        row.carry += cost;
        if (tokens > 2_000) results.push({ sessionId: file.session_id, agentId: file.agent_id, seq: first, ts: t.start, name: t.name, label: t.label, tokens, carried: callsUpTo[last]! - callsUpTo[again]!, cost });
      }
      tools.set(t.name, row);
    }
  }
  const top = <T extends { cost: number }>(list: T[], n: number): T[] => list.sort((a, b) => b.cost - a.cost).slice(0, n);
  return {
    total, calls, unpriced, setup,
    days: [...days.values()].sort((a, b) => a.day - b.day),
    sessions: [...sessions.values()].sort((a, b) => sum(b.cost) - sum(a.cost)),
    models: [...models.values()].sort((a, b) => sum(b.cost) - sum(a.cost)),
    rebuilds: top(rebuilds, 200), results: top(results, 60),
    tools: [...tools.values()].sort((a, b) => b.carry - a.carry),
  };
}
