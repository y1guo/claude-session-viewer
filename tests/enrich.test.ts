import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type DB } from "../src/server/db.js";
import { enrichTitles, failingLookups } from "../src/server/enrich.js";
import { defaultConfig, type Config, type EnricherConfig } from "../src/server/config.js";

let root: string;
let db: DB;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-enrich-"));
  db = openDb(join(root, "index.db"));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function seed(sessionId: string, firstPrompt: string, cwd = "/srv/agent_workspaces/task/workdir"): void {
  db.prepare("INSERT INTO session (session_id, file_path, cwd, first_prompt) VALUES (?,?,?,?)").run(
    sessionId,
    `/tmp/${sessionId}.jsonl`,
    cwd,
    firstPrompt,
  );
}

/** `echo` is a stand-in for a real resolver: whatever we build as argv comes back verbatim. */
function echoEnricher(overrides: Partial<EnricherConfig> = {}): EnricherConfig {
  return {
    name: "echo",
    enabled: true,
    when: { cwdMatches: "agent_workspaces" },
    extract: "issue is (?<issueId>[A-Za-z0-9-]+)",
    command: ["/bin/echo", '{"title":"resolved {issueId}","identifier":"ID-1"}'],
    titleFrom: "title",
    timeoutMs: 5000,
    ...overrides,
  };
}

const cfgWith = (e: EnricherConfig): Config => ({ ...defaultConfig, enrichers: [e] });

const titleOf = (sessionId: string): string | null =>
  (db.prepare("SELECT enriched_title FROM session WHERE session_id = ?").get(sessionId) as {
    enriched_title: string | null;
  }).enriched_title;

const HOUR = 60 * 60 * 1000;

describe("enrichTitles", () => {
  it("does nothing when no enricher is enabled", async () => {
    seed("s1", "issue is ABC-1");
    expect(await enrichTitles(db, cfgWith(echoEnricher({ enabled: false })))).toBe(0);
    expect(titleOf("s1")).toBeNull();
  });

  it("substitutes the capture by name and stores the resolved title", async () => {
    seed("s1", "issue is ABC-1");
    expect(await enrichTitles(db, cfgWith(echoEnricher()))).toBe(1);
    expect(titleOf("s1")).toBe("resolved ABC-1");
  });

  it("uses the prefix field when configured", async () => {
    seed("s1", "issue is ABC-1");
    await enrichTitles(db, cfgWith(echoEnricher({ prefixFrom: "identifier" })));
    expect(titleOf("s1")).toBe("ID-1 · resolved ABC-1");
  });

  it("skips sessions whose cwd does not match", async () => {
    seed("s1", "issue is ABC-1", "/srv/somewhere-else");
    expect(await enrichTitles(db, cfgWith(echoEnricher()))).toBe(0);
  });

  it("refuses a capture that would be read as a command-line flag", async () => {
    // execFile with argv is safe from shell metacharacters, but a leading '-' would still
    // be parsed as an option by the resolver.
    seed("s1", "issue is --output=/etc/passwd");
    expect(await enrichTitles(db, cfgWith(echoEnricher({ extract: "issue is (?<issueId>\\S+)" })))).toBe(0);
    expect(titleOf("s1")).toBeNull();
  });

  it("records a failed attempt so it is not retried on every pass", async () => {
    seed("s1", "issue is ABC-1");
    const missing = echoEnricher({ command: ["/nonexistent/definitely-not-a-binary", "{issueId}"] });
    expect(await enrichTitles(db, cfgWith(missing))).toBe(0);

    const row = db.prepare("SELECT enrich_key, enrich_attempted_at FROM session WHERE session_id='s1'").get() as {
      enrich_key: string | null;
      enrich_attempted_at: number | null;
    };
    expect(row.enrich_key).toBe("ABC-1");
    expect(row.enrich_attempted_at).toBeTypeOf("number");

    // A second pass must find no candidates at all.
    expect(await enrichTitles(db, cfgWith(missing))).toBe(0);
    const stillNull = db.prepare("SELECT COUNT(*) AS n FROM session WHERE enriched_title IS NULL").get();
    expect(stillNull).toEqual({ n: 1 });
  });

  it("says why nothing came back, and tries a broken command again sooner than a single id", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const due = (id: string): number => (db.prepare("SELECT enrich_attempted_at AS at FROM session WHERE session_id = ?").get(id) as { at: number }).at + 24 * HOUR - Date.now();
    // Stands in for a tool that is logged out, and then for one that knows every id but one.
    const tool = (script: string): Config => cfgWith(echoEnricher({ command: ["/bin/sh", "-c", script, "tool", "{issueId}"] }));
    seed("s1", "issue is ABC-1");
    seed("s2", "issue is ABC-2");
    await enrichTitles(db, tool("echo 'not logged in' >&2; exit 4"));
    expect(said.mock.calls).toEqual([['enricher "echo": no title for 2 of 2 sessions; the first: /bin/sh ended with code 4: not logged in']]);
    expect(due("s1")).toBeLessThanOrEqual(HOUR);
    const on = cfgWith(echoEnricher());
    expect(failingLookups(db, on)).toMatchObject([{ name: "echo", sessions: 2, problem: "/bin/sh ended with code 4: not logged in" }]);
    expect(failingLookups(db, defaultConfig)).toEqual([]);

    db.prepare("UPDATE session SET enrich_attempted_at = enrich_attempted_at - ?").run(HOUR + 1000);
    expect(await enrichTitles(db, tool(`[ "$1" = ABC-1 ] && echo '{"title":"Found"}'`))).toBe(1);
    expect(titleOf("s1")).toBe("Found");
    expect(failingLookups(db, on)).toEqual([]);
    expect(due("s2")).toBeGreaterThan(23 * HOUR);

    // Alone in its pass, the unknown id still waits a day, because the known one still resolves.
    db.prepare("UPDATE session SET enrich_attempted_at = enrich_attempted_at - ?").run(24 * HOUR + 1000);
    expect(await enrichTitles(db, tool(`[ "$1" = ABC-1 ] && echo '{"title":"Found"}'`))).toBe(0);
    expect(due("s2")).toBeGreaterThan(23 * HOUR);
    said.mockRestore();
  });

  it("survives a command that returns non-JSON", async () => {
    seed("s1", "issue is ABC-1");
    expect(await enrichTitles(db, cfgWith(echoEnricher({ command: ["/bin/echo", "not json"] })))).toBe(0);
    expect(titleOf("s1")).toBeNull();
  });

  it("resolves a repeated id once and reuses it", async () => {
    seed("s1", "issue is ABC-1");
    seed("s2", "issue is ABC-1");
    expect(await enrichTitles(db, cfgWith(echoEnricher()))).toBe(2);
    expect(titleOf("s1")).toBe("resolved ABC-1");
    expect(titleOf("s2")).toBe("resolved ABC-1");
  });
});
