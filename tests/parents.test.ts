import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig, type Config, type ParentSourceConfig } from "../src/server/config.js";
import { openDb, type DB } from "../src/server/db.js";
import { applyParents, fetchParents, parentsIn } from "../src/server/parents.js";

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, C] = [id(1), id(2), id(3)];

let root: string;
let db: DB;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-parents-"));
  db = openDb(join(root, "index.db"));
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const run = (sessionId: string | null, startedBySession: string | null, minute: number, runtime = "claude"): object => ({
  runtime,
  sessionId,
  startedBySession,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
});

/** A stand-in for the tool: a script that prints `output`, or fails like a stopped one. */
function source(output: unknown, overrides: Partial<ParentSourceConfig> = {}): ParentSourceConfig {
  const script = join(root, "tool");
  const body = output === null ? 'echo "error: not running" >&2; exit 1' : `cat <<'END'\n${JSON.stringify(output)}\nEND`;
  writeFileSync(script, `#!/bin/sh\n${body}\n`);
  chmodSync(script, 0o755);
  return {
    name: root, // failures are remembered by name
    enabled: true,
    command: [script],
    where: { runtime: "claude" },
    sessionFrom: "sessionId",
    parentFrom: "startedBySession",
    timeFrom: "createdAt",
    ...overrides,
  };
}

const cfgWith = (s: ParentSourceConfig): Config => ({ ...defaultConfig, parentSources: [s] });
const seed = (sessionId: string, parent: string | null = null): void =>
  void db.prepare("INSERT INTO session (session_id, file_path, parent_session_id, transcript_parent_id) VALUES (?,?,?,?)").run(sessionId, "", parent, parent);
const parentOf = (sessionId: string): string | null =>
  (db.prepare("SELECT parent_session_id AS p FROM session WHERE session_id = ?").get(sessionId) as { p: string | null }).p;

describe("parentsIn", () => {
  const parents = (...runs: unknown[]): object => Object.fromEntries(parentsIn(runs, source([])));

  it("takes the parent from a session's earliest run, in any order", () => {
    expect(parents(run(B, C, 9), run(B, A, 1), run(B, C, 5))).toEqual({ [B]: A });
  });

  it("names no parent when the earliest run has none, so agents that take turns make no circle", () => {
    expect(parents(run(A, B, 3), run(B, A, 2), run(A, null, 1))).toEqual({ [A]: null, [B]: A });
  });

  it("skips other runtimes, runs without a session and anything malformed", () => {
    expect(parents(run(B, A, 1, "codex"), run(null, A, 1), run("b", A, 1), null, 7, {})).toEqual({});
    expect(parents(run(C, C, 1), run(A, "a", 1))).toEqual({ [A]: null, [C]: null });
  });
});

describe("fetchParents and applyParents", () => {
  it("links a session, and keeps the parent its transcript names", async () => {
    seed(A);
    seed(B);
    seed(C, A);
    await fetchParents(db, cfgWith(source([run(B, A, 1), run(C, B, 2)])));
    expect(applyParents(db)).toBe(1);
    expect([parentOf(B), parentOf(C)]).toEqual([A, A]);
    expect(applyParents(db)).toBe(0);
  });

  it("links a session that is indexed after the tool named its parent", async () => {
    await fetchParents(db, cfgWith(source([run(B, A, 1)])));
    expect(applyParents(db)).toBe(0);
    seed(B);
    expect(applyParents(db)).toBe(1);
  });

  it("follows a source that changes its answer", async () => {
    seed(B);
    for (const [answer, shown] of [[C, C], [A, A], [null, null]] as const) {
      await fetchParents(db, cfgWith(source([run(B, answer, 1)])));
      expect(applyParents(db)).toBe(1);
      expect(parentOf(B)).toBe(shown);
    }
  });

  it("runs nothing unless the source is enabled", async () => {
    seed(B);
    await fetchParents(db, cfgWith(source([run(B, A, 1)], { enabled: false })));
    expect(applyParents(db)).toBe(0);
  });

  it("passes env to the command and expands the home folder", async () => {
    const script = join(root, "echo-env");
    writeFileSync(script, `#!/bin/sh\n[ "$TOOL_HOME" = "$HOME/.tool" ] && echo '${JSON.stringify([run(B, A, 1)])}'\n`);
    chmodSync(script, 0o755);
    seed(B);
    await fetchParents(db, cfgWith(source([], { command: [script], env: { TOOL_HOME: "~/.tool" } })));
    expect(applyParents(db)).toBe(1);
  });

  it("keeps known parents through a rebuild while the tool is stopped, and says why once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await fetchParents(db, cfgWith(source([run(B, A, 1)])));
    db.pragma("user_version = 1");
    db.close();
    db = openDb(join(root, "index.db"));
    seed(B);

    const stopped = cfgWith(source(null));
    await fetchParents(db, stopped);
    await fetchParents(db, stopped);
    expect(warn.mock.calls).toEqual([[`parent source ${root}: error: not running`]]);
    expect(applyParents(db)).toBe(1);
  });

  it("survives a missing command and output that is not a list", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await fetchParents(db, cfgWith(source([], { command: ["/nonexistent/tool"] })));
    await fetchParents(db, cfgWith(source({ runs: [] })));
    await fetchParents(db, cfgWith(source([], { command: ["/bin/echo", "private text"] })));
    expect(warn).toHaveBeenCalledTimes(3);
    expect(String(warn.mock.calls[2])).not.toContain("private");
  });
});
