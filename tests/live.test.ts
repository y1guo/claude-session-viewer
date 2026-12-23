import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readLiveSessions, sameStart, statusFor, type LiveSession } from "../src/server/live.js";

const env = process.env;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-live-"));
  mkdirSync(join(root, "sessions"), { recursive: true });
  env["CLAUDE_DIR"] = root;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  delete env["CLAUDE_DIR"];
});

function writeRecord(pid: number, body: Record<string, unknown>): void {
  writeFileSync(join(root, "sessions", `${pid}.json`), JSON.stringify({ pid, ...body }));
}

describe("readLiveSessions", () => {
  it("reports a session whose process is alive", () => {
    writeRecord(process.pid, { sessionId: "alive-1", status: "busy", name: "demo", cwd: "/srv/x" });
    const live = readLiveSessions();
    expect(live.get("alive-1")?.status).toBe("busy");
    expect(live.get("alive-1")?.name).toBe("demo");
  });

  it("calls an SDK session running when it publishes no busy/idle status", () => {
    writeRecord(process.pid, { sessionId: "sdk-1", entrypoint: "sdk-cli" });
    expect(readLiveSessions().get("sdk-1")?.status).toBe("running");
  });

  it("ignores a record whose process is gone", () => {
    // PID 0 is never a normal user process; kill(0, 0) addresses a process group.
    writeRecord(2_147_483_646, { sessionId: "dead-1", status: "idle" });
    expect(readLiveSessions().has("dead-1")).toBe(false);
  });

  it("ignores a stale record whose PID was recycled", () => {
    // Our own PID is alive, but the recorded start time belongs to a different process,
    // so the record must not resurrect a dead session.
    writeRecord(process.pid, { sessionId: "recycled-1", status: "busy", procStart: "Thu Jan  1 00:00:00 1970" });
    expect(readLiveSessions().has("recycled-1")).toBe(false);
  });

  it("accepts a start time recorded in local time or in UTC, and no other", () => {
    const at = new Date(2026, 11, 23, 1, 0, 50);
    const local = at.toString().replace(/^(\w+ \w+ \d+) (\d+) ([\d:]+).*/, "$1 $3 $2");
    const utc = at.toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+).*/, "$1 $3 $2 $5 $4");
    expect(sameStart(local, local)).toBe(true);
    expect(sameStart(utc, local)).toBe(true);
    expect(sameStart("Wed Dec 23 01:00:51 2026", local)).toBe(false);
  });

  it("ignores malformed files rather than failing", () => {
    writeFileSync(join(root, "sessions", "bad.json"), "{not json");
    writeRecord(process.pid, { sessionId: "ok-1", status: "idle" });
    expect(readLiveSessions().has("ok-1")).toBe(true);
  });
});

describe("statusFor", () => {
  const live = new Map<string, LiveSession>([
    [
      "s-live",
      { sessionId: "s-live", pid: 1, name: null, status: "busy", cwd: null, entrypoint: null, startedAt: null, updatedAt: null },
    ],
  ]);

  it("prefers the live registry", () => {
    expect(statusFor("s-live", Date.now() - 10_000_000, live)).toBe("busy");
  });

  it("marks a recently-written session recent", () => {
    expect(statusFor("s-other", Date.now() - 60_000, live)).toBe("recent");
  });

  it("marks an old session ended", () => {
    expect(statusFor("s-other", Date.now() - 60 * 60_000, live)).toBe("ended");
  });

  it("treats a session with no activity timestamp as ended", () => {
    expect(statusFor("s-other", null, live)).toBe("ended");
  });
});
