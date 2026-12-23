import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { liveSessionsDir } from "./paths.js";
import type { LiveStatus } from "../shared/types.js";

interface LiveRecord {
  pid: number;
  sessionId: string;
  cwd?: string;
  startedAt?: number;
  /** OS process start time as `ps` prints it — guards against PID reuse. */
  procStart?: string;
  version?: string;
  kind?: string;
  entrypoint?: string;
  name?: string;
  status?: "busy" | "idle";
  updatedAt?: number;
}

export interface LiveSession {
  sessionId: string;
  pid: number;
  name: string | null;
  status: LiveStatus;
  cwd: string | null;
  entrypoint: string | null;
  startedAt: number | null;
  updatedAt: number | null;
}

/** The process table changes far more slowly than requests arrive. */
const PS_CACHE_MS = 2_000;
let psCache: { at: number; map: Map<number, string> } | null = null;

/** pid -> process start time, so a recycled PID can't resurrect a dead session. */
function processStartTimes(): Map<number, string> {
  if (psCache && Date.now() - psCache.at < PS_CACHE_MS) return psCache.map;
  const map = new Map<number, string>();
  try {
    const out = execFileSync("ps", ["-eo", "pid=,lstart="], { encoding: "utf8", timeout: 3000 });
    for (const line of out.split("\n")) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (m) map.set(Number(m[1]), m[2]!.trim());
    }
  } catch {
    // Non-fatal: without it we fall back to a liveness check alone.
  }
  psCache = { at: Date.now(), map };
  return map;
}

/**
 * Whether a recorded start time is the process's. `ps` prints local time; Claude Code has
 * recorded both local time and UTC, neither with a zone, so either reading counts.
 */
export function sameStart(recorded: string, actual: string): boolean {
  const at = Date.parse(actual);
  return recorded === actual || at === Date.parse(recorded) || at === Date.parse(`${recorded} UTC`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Read the live-session registry that each running Claude Code process maintains.
 * Stale files survive crashes, so a record counts as live only when the PID is alive AND
 * its start time still matches what the file recorded.
 */
export function readLiveSessions(): Map<string, LiveSession> {
  const result = new Map<string, LiveSession>();
  let files: string[];
  try {
    files = readdirSync(liveSessionsDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return result;
  }
  const starts = processStartTimes();

  for (const f of files) {
    let rec: LiveRecord;
    try {
      rec = JSON.parse(readFileSync(join(liveSessionsDir(), f), "utf8")) as LiveRecord;
    } catch {
      continue;
    }
    if (!rec.pid || !rec.sessionId) continue;
    if (!alive(rec.pid)) continue;
    if (rec.procStart && starts.size > 0) {
      const actual = starts.get(rec.pid);
      if (actual && !sameStart(rec.procStart.trim(), actual)) continue; // PID was recycled
    }
    result.set(rec.sessionId, {
      sessionId: rec.sessionId,
      pid: rec.pid,
      name: rec.name ?? null,
      // SDK sessions don't publish busy/idle; "running" is all we can honestly say.
      status: rec.status ?? "running",
      cwd: rec.cwd ?? null,
      entrypoint: rec.entrypoint ?? null,
      startedAt: rec.startedAt ?? null,
      updatedAt: rec.updatedAt ?? null,
    });
  }
  return result;
}

/** Sessions with no live process but very recent writes are shown as "recent". */
export function statusFor(sessionId: string, lastActivityAt: number | null, live: Map<string, LiveSession>, recentMs = 5 * 60_000): LiveStatus {
  const l = live.get(sessionId);
  if (l) return l.status;
  if (lastActivityAt && Date.now() - lastActivityAt < recentMs) return "recent";
  return "ended";
}
