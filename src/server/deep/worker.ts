import { findTranscripts, type Target } from "../indexer.js";
import { projectsDir } from "../paths.js";
import { scanFile } from "./search.js";
import { deepDbPath, DeepIndexer, lineFinder, openDeepDb } from "./store.js";
import type { SearchHit } from "../../shared/deep.js";
import type { FromWorker, ToWorker } from "./client.js";

/**
 * Reading 2 GB of transcripts takes seconds, so it happens here, away from the thread that
 * answers requests. Between files the worker looks at its messages, so a session someone
 * just opened never waits for the whole history.
 */
const send = (m: FromWorker): void => {
  if (process.connected) process.send!(m);
};
const db = openDeepDb(deepDbPath());
const indexer = new DeepIndexer(db);
const breathe = (): Promise<void> => new Promise((r) => setImmediate(r));
const SWEEP_MS = 60_000;

/** Records that only repeat text of others. A search of everything skips them; one inside a transcript does not. */
const ECHOES = new Set(["api-request-blob", "attachment/prompt_snapshot", "last-prompt", "queue-operation", "ai-title", "custom-title"]);

function sync(targets: Target[]): number {
  let changed = 0;
  for (const t of targets) {
    try {
      if (indexer.sync(t)) changed++;
    } catch (err) {
      console.warn(`deep index: skipping ${t.path}: ${String(err)}`);
    }
  }
  return changed;
}

let first = true;
async function sweep(): Promise<void> {
  const targets = findTranscripts(projectsDir()).sort((a, b) => b.mtime - a.mtime);
  const known = new Map((db.prepare("SELECT path, size, mtime FROM file").all() as { path: string; size: number; mtime: number }[]).map((f) => [f.path, f]));
  const stale = targets.filter((t) => known.get(t.path)?.size !== t.size || known.get(t.path)?.mtime !== t.mtime);
  indexer.prune(new Set(targets.map((t) => t.path)));
  let done = 0;
  let said = 0;
  for (const t of stale) {
    sync([t]);
    done++;
    if (first && Date.now() - said > 200) {
      said = Date.now();
      send({ type: "progress", done, total: stale.length });
    }
    await breathe();
  }
  if (first) send({ type: "progress", done: stale.length, total: stale.length });
  first = false;
}

/** Searches that are wanted; a cancelled one leaves. */
const searches = new Set<number>();
async function search(id: number, query: string, files: number[] | null, limit: number, perFile: number): Promise<void> {
  searches.add(id);
  const rows = (db.prepare("SELECT id, path, session_id, agent_id, size FROM file ORDER BY mtime DESC").all() as { id: number; path: string; session_id: string; agent_id: string | null; size: number }[])
    .filter((f) => !files || files.includes(f.id));
  const lineOf = lineFinder(db);
  let found = 0;
  for (const f of rows) {
    if (!searches.has(id)) break;
    const hits: SearchHit[] = [];
    try {
      for (const m of scanFile(f.path, f.size, query)) {
        const line = lineOf(f.id, m.off);
        if (!line || (!files && ECHOES.has(line.kind))) continue;
        hits.push({ file: f.id, sessionId: f.session_id, agentId: f.agent_id, n: line.n, kind: line.kind, ts: line.ts, before: m.before, match: m.match, after: m.after });
        if (hits.length >= perFile || found + hits.length >= limit) break;
      }
    } catch {
      continue; // deleted since the last sweep
    }
    found += hits.length;
    if (hits.length) send({ type: "hits", id, hits });
    if (found >= limit) break;
    await breathe();
  }
  searches.delete(id);
  send({ type: "done", id });
}

process.on("disconnect", () => process.exit(0));
process.on("message", (m: ToWorker) => {
  if (m.type === "sync") {
    sync(m.targets);
    send({ type: "done", id: m.id });
  } else if (m.type === "search") void search(m.id, m.query, m.files, m.limit, m.perFile);
  else if (m.type === "cancel") searches.delete(m.id);
});

send({ type: "ready" });
const loop = (): void => {
  sweep()
    .catch((err: unknown) => console.error("deep index sweep failed:", err))
    .finally(() => setTimeout(loop, SWEEP_MS).unref());
};
loop();
