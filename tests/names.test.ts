import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/server/db.js";
import { isPlaceholder, syncClaudeNames } from "../src/server/names.js";

let root: string;
let db: DB;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-names-"));
  db = openDb(join(root, "index.db"));
  db.prepare("INSERT INTO session (session_id) VALUES ('s1')").run();
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const name = (): unknown => db.prepare("SELECT claude_name FROM session WHERE session_id = 's1'").pluck().get();
const sync = (output: string | null): Promise<number> => syncClaudeNames(db, () => Promise.resolve(output));
const open = (n?: string): string =>
  JSON.stringify([
    { sessionId: "s1", cwd: "/work/my app", ...(n ? { name: n } : {}) },
    { sessionId: "unknown", name: "Not indexed" },
  ]);

describe("syncClaudeNames", () => {
  it("saves names, follows renames and keeps the name of a closed session", async () => {
    expect(await sync(open("Fix the export button"))).toBe(1);
    expect(await sync(open("Fix the export button"))).toBe(0);
    expect(await sync(open("Fix Safari export"))).toBe(1);
    expect(await sync("[]")).toBe(0);
    expect(name()).toBe("Fix Safari export");
  });

  it("changes nothing without the command, a name or readable output", async () => {
    for (const output of [null, "", "not json", "{}", "[null]", open(), open("my app-3f")]) expect(await sync(output)).toBe(0);
    expect(name()).toBeNull();
  });
});

describe("isPlaceholder", () => {
  it("tells stand-in names from titles", () => {
    for (const n of ["my-app-3f", "mac-quiet-otter", "my.host-calm-fox"]) expect(isPlaceholder(n, "/work/my-app")).toBe(true);
    for (const n of ["Refactoring", "Re-index the archive", "修复导出按钮"]) expect(isPlaceholder(n, "/work/my-app")).toBe(false);
  });
});
