import { Hono } from "hono";
import { streamText } from "hono/streaming";
import { closeSync, openSync, readSync } from "node:fs";
import { contextLimitFor, loadConfig } from "../config.js";
import type { DB } from "../db.js";
import type { Target } from "../indexer.js";
import { readLiveSessions } from "../live.js";
import type {
  ContextPart, ContextResponse, DaysResponse, DeepCall, DeepEvent, DeepStatus, DeepTool, FileInfo, Lane, LanesResponse, LinesResponse,
  MetricsResponse, ReplayResponse, SetupResponse, ShapesResponse, SpendResponse,
} from "../../shared/deep.js";
import { contextOf, copies, divide, localDay, redoOf, splitCost, sum, type CallDbRow, type FileRow } from "./calls.js";
import type { Deep } from "./client.js";
import { metricsOf } from "./metrics.js";
import { nextList, oneLine, partsOf } from "./parser.js";
import { scaleOf } from "./scale.js";
import { setupOf } from "./setup.js";
import { spendOf } from "./spend.js";
import type { DeepDb } from "./store.js";

const infoOf = (f: FileRow): FileInfo => ({ id: f.id, path: f.path, sessionId: f.session_id, agentId: f.agent_id, size: f.size, lines: f.lines });
function readLine(fd: number, off: number, len: number): string {
  const buf = Buffer.allocUnsafe(len);
  let got = 0;
  while (got < len) {
    const n = readSync(fd, buf, got, len - got, off + got);
    if (n <= 0) break;
    got += n;
  }
  return buf.toString("utf8", 0, got);
}

/** One readable line about a record, built from its own fields. */
function summarize(raw: string): string {
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return oneLine(raw, 200);
  }
  const message = (r["message"] ?? null) as { role?: string; content?: unknown } | null;
  if (message?.role) {
    const parts = partsOf({ role: message.role, content: message.content });
    const main = parts.find((p) => p.type !== "reminder" && p.text) ?? parts[0];
    if (main) return oneLine(main.name ? `${main.name} ${main.text}` : main.text || `(${main.type} without text)`, 220);
  }
  const attachment = r["attachment"] as Record<string, unknown> | undefined;
  const skip = new Set(["type", "timestamp", "uuid", "parentUuid", "sessionId", "version", "cwd", "gitBranch", "userType", "entrypoint", "isSidechain", "subtype", "slug", "rendered", "renderedRole"]);
  return oneLine(
    Object.entries(attachment ?? r)
      .filter(([k, v]) => !skip.has(k) && v !== null && v !== "")
      .map(([k, v]) => `${k} ${typeof v === "object" ? JSON.stringify(v).slice(0, 160) : String(v)}`)
      .join(", "),
    220,
  );
}

const STOPPED = "The process that reads the transcripts stopped. It is being started again; the log of the service says why it ended.";
const DAY = 86_400_000;
const SHAPE_POINTS = 56;

export function createDeepRoutes(index: DB, deep: Deep): Hono {
  const app = new Hono();
  const filesOf = (db: DeepDb, sessionId: string): FileRow[] =>
    db.prepare("SELECT * FROM file WHERE session_id = ? ORDER BY agent_id IS NOT NULL, id").all(sessionId) as FileRow[];

  /** Read what the session has written since it was last looked at. */
  async function freshen(sessionIds: string[]): Promise<void> {
    const stmt = index.prepare("SELECT path, size, mtime, session_id AS sessionId, agent_id AS agentId FROM file WHERE session_id = ?");
    await deep.sync(sessionIds.flatMap((id) => stmt.all(id) as Target[]));
  }

  app.use("/api/next/*", async (c, next) => {
    if (!deep.db() && c.req.path !== "/api/next/status") return c.json({ error: deep.stopped() ? STOPPED : "The transcripts are still being opened. Try again in a moment." }, 503);
    await next();
  });

  app.get("/api/next/status", (c) => {
    const progress = deep.progress();
    const files = (deep.db()?.prepare("SELECT COUNT(*) FROM file").pluck().get() as number | undefined) ?? 0;
    return c.json({ ready: Boolean(progress && progress.done >= progress.total), done: progress?.done ?? 0, total: progress?.total ?? 0, files, stopped: deep.stopped() } satisfies DeepStatus);
  });

  app.get("/api/next/replay/:session", async (c) => {
    const db = deep.db()!;
    const id = c.req.param("session");
    await freshen([id]);
    const files = filesOf(db, id);
    const agent = c.req.query("agent") || null;
    const file = files.find((f) => f.agent_id === agent);
    if (!file) return c.json({ error: "not found" }, 404);
    const cfg = loadConfig();
    const rows = db.prepare("SELECT * FROM call WHERE file_id = ? ORDER BY seq").all(file.id) as CallDbRow[];
    let before = 0;
    const calls = rows.map((r): DeepCall => {
      const context = contextOf(r);
      const redo = redoOf(r, before);
      before = context;
      return {
        seq: r.seq, line: r.line, lastLine: r.last_line, start: r.start, ts: r.ts, end: r.end, model: r.model, effort: r.effort, fast: r.speed === "fast",
        input: r.input, read: r.read, write: r.w5 + r.w1h, output: r.output, thinking: r.thinking, context, limit: contextLimitFor(r.model, cfg),
        layers: divide(context, JSON.parse(r.sizes) as number[]), recorded: r.req !== null, cause: r.cause, redo, gap: r.gap, say: r.say,
        cost: cfg.showCost === false ? null : splitCost(r, redo, cfg),
      };
    });
    const tools = (db.prepare("SELECT id, name, label, seq, line, result_line AS resultLine, start, end, error, tokens FROM tool WHERE file_id = ? ORDER BY line").all(file.id) as (Omit<DeepTool, "error"> & { error: number })[])
      .map((t): DeepTool => ({ ...t, error: t.error === 1 }));
    const events = db.prepare("SELECT line, kind, ts, seq, label FROM event WHERE file_id = ? ORDER BY line").all(file.id) as DeepEvent[];
    return c.json({ file: infoOf(file), files: files.map(infoOf), scale: scaleOf(db), calls, tools, events } satisfies ReplayResponse);
  });

  /** Everything the model was sent in one call, part by part. */
  app.get("/api/next/context/:file/:seq", (c) => {
    const db = deep.db()!;
    const file = db.prepare("SELECT * FROM file WHERE id = ?").get(c.req.param("file")) as FileRow | undefined;
    const call = db.prepare("SELECT * FROM call WHERE file_id = ? AND seq = ?").get(c.req.param("file"), c.req.param("seq")) as CallDbRow | undefined;
    if (!file || !call) return c.json({ error: "not found" }, 404);
    const total = contextOf(call);
    if (call.req === null) return c.json({ recorded: false, missing: 0, messages: 0, total, parts: [] } satisfies ContextResponse);

    interface ReqDb { idx: number; line: number; base: number | null; keep: number; tail: string; shape: string }
    const reqAt = db.prepare("SELECT * FROM req WHERE file_id = ? AND idx = ?");
    const chain: ReqDb[] = [];
    for (let at: number | null = call.req; at !== null; ) {
      const q = reqAt.get(file.id, at) as ReqDb | undefined;
      if (!q) break;
      chain.push(q);
      // A request can only build on an earlier one; anything else would never end.
      at = q.base !== null && q.base < q.idx ? q.base : null;
    }
    let list: number[] = [];
    let missing = 0;
    for (const q of [...chain].reverse()) list = nextList(list, q.keep, JSON.parse(q.tail) as number[]);

    const msgAt = db.prepare("SELECT role, lines, form FROM msg WHERE file_id = ? AND idx = ?");
    const lineAt = db.prepare("SELECT off, len FROM line WHERE file_id = ? AND n = ?");
    const shape = db.prepare("SELECT line, sys, tools, detail FROM shape WHERE file_id = ? AND hash = ?").get(file.id, chain[0]?.shape) as { line: number; sys: number; tools: number; detail: string } | undefined;
    const raw: (Omit<ContextPart, "tokens"> & { chars: number })[] = [];
    if (shape) {
      raw.push({ layer: 0, type: "system", chars: shape.sys, preview: "Claude Code’s own instructions", line: shape.line });
      for (const [name, chars] of JSON.parse(shape.detail) as [string, number][]) raw.push({ layer: 1, type: "tool", name, chars, preview: "", line: shape.line });
    }
    const fd = openSync(file.path, "r");
    try {
      for (const idx of list) {
        const m = idx < 0 ? undefined : (msgAt.get(file.id, idx) as { role: string; lines: string; form: string } | undefined);
        if (!m) {
          missing++;
          continue;
        }
        for (const n of JSON.parse(m.lines) as number[]) {
          const at = lineAt.get(file.id, n) as { off: number; len: number };
          const message = (JSON.parse(readLine(fd, at.off, at.len)) as { message: { content: unknown } }).message;
          for (const p of partsOf({ role: m.role, content: message.content })) {
            if (m.form === "nothink" && p.type === "thinking") continue;
            raw.push({ layer: p.layer, type: p.type, name: p.name, chars: p.chars, preview: oneLine(p.text, 240), line: n });
          }
        }
      }
    } catch {
      return c.json({ error: "The transcript changed while it was being read. Refresh to read it again." }, 409);
    } finally {
      closeSync(fd);
    }
    const tokens = divide(total, raw.map((p) => p.chars));
    const parts = raw.map(({ chars: _, ...p }, i): ContextPart => ({ ...p, tokens: tokens[i]! }));
    return c.json({ recorded: true, missing, messages: list.length, total, parts } satisfies ContextResponse);
  });

  app.get("/api/next/lines/:file", async (c) => {
    const db = deep.db()!;
    const read = (): FileRow | undefined => db.prepare("SELECT * FROM file WHERE id = ?").get(c.req.param("file")) as FileRow | undefined;
    const known = read();
    if (known) await freshen([known.session_id]);
    const file = read();
    if (!file) return c.json({ error: "not found" }, 404);
    const body: LinesResponse = { file: infoOf(file), kinds: [], n: [], kind: [], ts: [] };
    const seen = new Map<string, number>();
    for (const l of db.prepare("SELECT n, kind, ts FROM line WHERE file_id = ? ORDER BY n").all(file.id) as { n: number; kind: string; ts: number | null }[]) {
      let k = seen.get(l.kind);
      if (k === undefined) {
        k = body.kinds.push(l.kind) - 1;
        seen.set(l.kind, k);
      }
      body.n.push(l.n);
      body.kind.push(k);
      body.ts.push(l.ts);
    }
    return c.json(body);
  });

  app.get("/api/next/summaries/:file", (c) => {
    const db = deep.db()!;
    const path = db.prepare("SELECT path FROM file WHERE id = ?").pluck().get(c.req.param("file")) as string | undefined;
    if (!path) return c.json({ error: "not found" }, 404);
    const wanted = (c.req.query("n") ?? "").split(",").filter(Boolean).map(Number).filter(Number.isInteger).slice(0, 200);
    const at = db.prepare("SELECT off, len FROM line WHERE file_id = ? AND n = ?");
    const out: Record<number, string> = {};
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      return c.json({ error: "The transcript is no longer on this computer." }, 410);
    }
    try {
      for (const n of wanted) {
        const l = at.get(c.req.param("file"), n) as { off: number; len: number } | undefined;
        if (l) out[n] = summarize(readLine(fd, l.off, l.len));
      }
    } finally {
      closeSync(fd);
    }
    return c.json(out);
  });

  /** One line exactly as Claude Code wrote it. */
  app.get("/api/next/raw/:file/:n", (c) => {
    const db = deep.db()!;
    const l = db.prepare("SELECT path, off, len FROM line JOIN file ON file.id = line.file_id WHERE file_id = ? AND n = ?").get(c.req.param("file"), c.req.param("n")) as { path: string; off: number; len: number } | undefined;
    if (!l) return c.json({ error: "not found" }, 404);
    try {
      const fd = openSync(l.path, "r");
      try {
        return c.text(readLine(fd, l.off, l.len));
      } finally {
        closeSync(fd);
      }
    } catch {
      return c.json({ error: "The transcript is no longer on this computer." }, 410);
    }
  });

  /** Search the transcripts themselves. Hits arrive as they are found, one JSON array a line. */
  app.get("/api/next/search", (c) => {
    const q = (c.req.query("q") ?? "").trim();
    const file = Number(c.req.query("file")) || null;
    const abort = new AbortController();
    return streamText(c, async (stream) => {
      stream.onAbort(() => abort.abort());
      if (q.length < 2) return;
      let chain = Promise.resolve();
      const whole = await deep.search(q, file ? [file] : null, file ? 5_000 : 80, file ? 5_000 : 4, (hits) => {
        chain = chain.then(() => stream.write(`${JSON.stringify(hits)}\n`)).then(() => undefined, () => undefined);
      }, abort.signal);
      await chain;
      if (!whole) await stream.write(`${JSON.stringify({ error: STOPPED })}\n`);
    });
  });

  app.get("/api/next/lanes", async (c) => {
    const db = deep.db()!;
    const to = Date.now();
    const from = Number(c.req.query("from")) || to - 6 * 3_600_000;
    const ids = (index.prepare("SELECT session_id FROM session WHERE last_activity_at >= ?").pluck().all(from) as string[]);
    const live = [...readLiveSessions().keys()];
    await freshen([...new Set([...live, ...ids])]);
    const want = new Set([...live, ...ids]);
    const lanes: Lane[] = [];
    for (const id of want) {
      const file = filesOf(db, id).find((f) => f.agent_id === null);
      if (!file) continue;
      const calls = db.prepare("SELECT * FROM call WHERE file_id = ? AND ts >= ? ORDER BY seq").all(file.id, from) as CallDbRow[];
      // More points than a lane has pixels add weight, not detail. Both sides of a compaction stay.
      const step = Math.max(1, Math.floor(calls.length / 240));
      const points = calls.filter((r, i) => i % step === 0 || i === calls.length - 1 || r.cause || calls[i + 1]!.cause).map((r): Lane["points"][number] => {
        const l = divide(contextOf(r), JSON.parse(r.sizes) as number[]);
        return [r.ts, contextOf(r), l[5]!, l[4]! + l[3]!];
      });
      const lastTool = db.prepare("SELECT name, label, start, end FROM tool WHERE file_id = ? ORDER BY line DESC LIMIT 1").get(file.id) as { name: string; label: string; start: number; end: number | null } | undefined;
      const lastSay = db.prepare("SELECT say, end FROM call WHERE file_id = ? AND say IS NOT NULL ORDER BY seq DESC LIMIT 1").get(file.id) as { say: string; end: number } | undefined;
      const doing: Lane["doing"] =
        lastTool && (lastTool.end === null || lastTool.start >= (lastSay?.end ?? 0))
          ? { kind: "tool", name: lastTool.name, label: lastTool.label }
          : lastSay ? { kind: "say", name: "", label: lastSay.say } : null;
      lanes.push({ sessionId: id, points, doing });
    }
    return c.json({ from, to, scale: scaleOf(db), lanes } satisfies LanesResponse);
  });

  /** Every session's context from first call to last, in few enough points to draw in a list row. */
  app.get("/api/next/shapes", (c) => {
    const db = deep.db()!;
    const rows = db.prepare("SELECT session_id AS id, input + read + w5 + w1h AS context, sizes FROM call JOIN file ON file.id = call.file_id WHERE agent_id IS NULL ORDER BY file_id, seq").all() as { id: string; context: number; sizes: string }[];
    const bySession = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = bySession.get(r.id);
      if (list) list.push(r);
      else bySession.set(r.id, [r]);
    }
    const out: ShapesResponse["shapes"] = {};
    for (const [id, calls] of bySession) {
      const n = Math.min(SHAPE_POINTS, calls.length);
      out[id] = Array.from({ length: n }, (_, i) => {
        // The largest call of each stretch, so that a peak never disappears.
        const from = Math.floor((i * calls.length) / n);
        let top = calls[from]!;
        for (let k = from + 1; k < Math.floor(((i + 1) * calls.length) / n); k++) if (calls[k]!.context > top.context) top = calls[k]!;
        const l = divide(top.context, JSON.parse(top.sizes) as number[]);
        return [top.context, l[5]!, l[4]! + l[3]!];
      });
    }
    return c.json({ scale: scaleOf(db), shapes: out } satisfies ShapesResponse);
  });

  /** How much was going on in each quarter of an hour of the last days, in local time. */
  app.get("/api/next/days", (c) => {
    const db = deep.db()!;
    const cfg = loadConfig();
    const count = Math.min(60, Number(c.req.query("days")) || 14);
    const first = new Date();
    first.setHours(0, 0, 0, 0);
    first.setDate(first.getDate() - count + 1);
    const days = new Map<number, DaysResponse["days"][number]>();
    for (let i = 0; i < count; i++) {
      const day = new Date(first);
      day.setDate(day.getDate() + i);
      days.set(day.getTime(), { day: day.getTime(), calls: Array<number>(96).fill(0), cost: Array<number>(96).fill(0) });
    }
    const copied = copies(db, index);
    for (const r of db.prepare("SELECT * FROM call WHERE ts >= ?").all(first.getTime()) as CallDbRow[]) {
      const row = days.get(localDay(r.ts));
      if (!row || copied(r)) continue;
      const at = new Date(r.ts);
      const slot = at.getHours() * 4 + Math.floor(at.getMinutes() / 15);
      row.calls[slot]!++;
      if (cfg.showCost !== false) row.cost[slot]! += sum(splitCost(r, 0, cfg) ?? []);
    }
    return c.json({ days: [...days.values()] } satisfies DaysResponse);
  });

  app.get("/api/next/metrics", (c) => c.json(metricsOf(deep.db()!, index, loadConfig()) satisfies MetricsResponse));

  app.get("/api/next/spend", (c) => {
    const cfg = loadConfig();
    if (cfg.showCost === false) return c.json({ error: "Costs are switched off in the configuration." }, 404);
    const session = c.req.query("session");
    return c.json(spendOf(deep.db()!, index, cfg, Number(c.req.query("from")) || 0, Number(c.req.query("to")) || Date.now(), session ? { session, agent: c.req.query("agent") } : undefined) satisfies SpendResponse);
  });

  /** What was in the context before anyone said a word, and whether it was ever used. */
  app.get("/api/next/setup", (c) =>
    c.json(setupOf(deep.db()!, index, loadConfig(), Number(c.req.query("from")) || Date.now() - 7 * DAY) satisfies SetupResponse));

  return app;
}
