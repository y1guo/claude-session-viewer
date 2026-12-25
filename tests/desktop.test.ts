import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/server/db.js";
import { syncDesktopTitles } from "../src/server/desktop.js";

let root: string;
let db: DB;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-desktop-"));
  mkdirSync(join(root, "account", "org"), { recursive: true });
  db = openDb(join(root, "index.db"));
  db.prepare("INSERT INTO session (session_id) VALUES ('s1')").run();
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const file = (name: string): string => join(root, "account", "org", name);
const title = (id = "s1"): unknown => (db.prepare("SELECT desktop_title AS t FROM session WHERE session_id = ?").get(id) as { t: unknown }).t;

describe("syncDesktopTitles", () => {
  it("copies titles, follows renames and reports only real changes", () => {
    writeFileSync(file("local_a.json"), JSON.stringify({ cliSessionId: "s1", title: "Fix the export button" }));
    expect(syncDesktopTitles(db, root)).toBe(1);
    expect(title()).toBe("Fix the export button");
    expect(syncDesktopTitles(db, root)).toBe(0);

    writeFileSync(file("local_a.json"), JSON.stringify({ cliSessionId: "s1", title: "Fix Safari export" }));
    utimesSync(file("local_a.json"), new Date(), new Date(Date.now() + 5000));
    expect(syncDesktopTitles(db, root)).toBe(1);
    expect(title()).toBe("Fix Safari export");
  });

  it("drops a saved name only when the app's title changes", () => {
    const name = (): unknown => db.prepare("SELECT claude_name FROM session").pluck().get();
    db.prepare("UPDATE session SET claude_name = 'Saved'").run();
    writeFileSync(file("local_a.json"), JSON.stringify({ cliSessionId: "s1", title: "Saved" }));
    syncDesktopTitles(db, root);
    expect(name()).toBe("Saved");
    writeFileSync(file("local_a.json"), JSON.stringify({ cliSessionId: "s1", title: "Renamed while closed" }));
    utimesSync(file("local_a.json"), new Date(), new Date(Date.now() + 5000));
    syncDesktopTitles(db, root);
    expect(name()).toBeNull();
  });

  it("titles a session that is indexed after its file was first read", () => {
    writeFileSync(file("local_b.json"), JSON.stringify({ cliSessionId: "s2", title: "Later" }));
    expect(syncDesktopTitles(db, root)).toBe(0);
    db.prepare("INSERT INTO session (session_id) VALUES ('s2')").run();
    expect(syncDesktopTitles(db, root)).toBe(1);
    expect(title("s2")).toBe("Later");
  });

  it("keeps a title whose file is gone, and ignores broken or unrelated files", () => {
    writeFileSync(file("local_a.json"), JSON.stringify({ cliSessionId: "s1", title: "Kept" }));
    syncDesktopTitles(db, root);
    rmSync(file("local_a.json"));
    writeFileSync(file("local_c.json"), "{ half");
    writeFileSync(file("local_d.json"), JSON.stringify({ cliSessionId: "s1" }));
    writeFileSync(file("scheduled-tasks.json"), JSON.stringify({ cliSessionId: "s1", title: "No" }));
    expect(syncDesktopTitles(db, root)).toBe(0);
    expect(title()).toBe("Kept");
  });

  it("does nothing when the desktop app is not installed", () => {
    expect(syncDesktopTitles(db, join(root, "missing"))).toBe(0);
  });
});
