import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/server/db.js";
import { enrichTitles } from "../src/server/enrich.js";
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
