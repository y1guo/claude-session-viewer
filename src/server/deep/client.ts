import Database from "better-sqlite3";
import { fork, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Target } from "../indexer.js";
import { deepDbPath, type DeepDb } from "./store.js";
import type { SearchHit } from "../../shared/deep.js";

export type ToWorker =
  | { type: "sync"; id: number; targets: Target[] }
  | { type: "search"; id: number; query: string; files: number[] | null; limit: number; perFile: number }
  | { type: "cancel"; id: number };
export type FromWorker =
  | { type: "ready" }
  | { type: "progress"; done: number; total: number }
  | { type: "hits"; id: number; hits: SearchHit[] }
  | { type: "done"; id: number };

/** The deep index as the request handlers see it: read here, written by the worker. */
export interface Deep {
  db: () => DeepDb | null;
  /** How far the first pass over the whole history is; null until it starts. */
  progress: () => { done: number; total: number } | null;
  /** The indexing process ended and has not come back yet, so nothing here changes. */
  stopped: () => boolean;
  sync: (targets: Target[]) => Promise<void>;
  /** Resolves to false when the process ended before the search did. */
  search: (query: string, files: number[] | null, limit: number, perFile: number, onHits: (hits: SearchHit[]) => void, signal: AbortSignal) => Promise<boolean>;
  close: () => void;
}

const RETRY_MIN = 1_000;
const RETRY_MAX = 5 * 60_000;
/** Running this long, the process is healthy again. */
const HEALTHY = 10 * 60_000;

export function startDeep(): Deep {
  let db: DeepDb | null = null;
  let progress: { done: number; total: number } | null = null;
  let nextId = 1;
  let stopped = false;
  let closed = false;
  let wait = RETRY_MIN;
  let worker: ChildProcess;
  const waiting = new Map<number, { resolve: (whole: boolean) => void; onHits?: (hits: SearchHit[]) => void }>();
  // A process rather than a thread: tsx cannot load TypeScript in a worker thread on every
  // supported version of Node.
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const start = (): void => {
    const began = Date.now();
    const child = (worker = fork(fileURLToPath(new URL("./worker.ts", import.meta.url)), [], { execArgv: ["--import", tsx] }));
    child.on("message", (raw) => {
      const m = raw as FromWorker;
      if (m.type === "ready") {
        db ??= new Database(deepDbPath(), { readonly: true });
        stopped = false;
      } else if (m.type === "progress") progress = { done: m.done, total: m.total };
      else if (m.type === "hits") waiting.get(m.id)?.onHits?.(m.hits);
      else {
        waiting.get(m.id)?.resolve(true);
        waiting.delete(m.id);
      }
    });
    let ended = false;
    const end = (why: unknown): void => {
      if (ended || closed) return;
      ended = true;
      stopped = true;
      for (const w of waiting.values()) w.resolve(false);
      waiting.clear();
      if (Date.now() - began > HEALTHY) wait = RETRY_MIN;
      // The interface at / does not use this index, so the service goes on without it meanwhile.
      console.error(`deep index stopped (${String(why)}); starting it again in ${wait / 1000} s`);
      setTimeout(() => { if (!closed) start(); }, wait).unref();
      wait = Math.min(RETRY_MAX, wait * 2);
    };
    child.on("error", end);
    child.on("exit", (code, signal) => end(signal ?? `exit ${code}`));
  };
  start();
  const tell = (m: ToWorker): void => {
    if (worker.connected) worker.send(m);
  };
  const ask = (m: ToWorker, onHits?: (hits: SearchHit[]) => void): Promise<boolean> =>
    stopped ? Promise.resolve(false) : new Promise((resolve) => {
      waiting.set(m.id, { resolve, onHits });
      tell(m);
    });

  return {
    db: () => db,
    progress: () => progress,
    stopped: () => stopped,
    sync: async (targets) => {
      if (!db) return;
      const known = db.prepare("SELECT size, mtime FROM file WHERE path = ?");
      const stale = targets.filter((t) => {
        const k = known.get(t.path) as { size: number; mtime: number } | undefined;
        try {
          const st = statSync(t.path);
          return k?.size !== st.size || k.mtime !== Math.floor(st.mtimeMs);
        } catch {
          return k !== undefined;
        }
      });
      if (stale.length) await ask({ type: "sync", id: nextId++, targets: stale });
    },
    search: async (query, files, limit, perFile, onHits, signal) => {
      const id = nextId++;
      signal.addEventListener("abort", () => tell({ type: "cancel", id }));
      return ask({ type: "search", id, query, files, limit, perFile }, onHits);
    },
    close: () => {
      closed = true;
      db?.close();
      worker.kill();
    },
  };
}
