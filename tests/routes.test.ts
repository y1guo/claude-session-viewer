import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/server/db.js";
import { createRoutes } from "../src/server/routes.js";
import type { SessionsResponse } from "../src/shared/types.js";

let root: string;
let db: DB;
let app: ReturnType<typeof createRoutes>;

const vars = process.env;

function session(id: string, fields: Record<string, string | null>) {
  db.prepare(
    `INSERT INTO session (session_id, cwd, project_group, first_prompt, enriched_title, ai_title, last_activity_at)
     VALUES (@session_id, @cwd, @project_group, @first_prompt, @enriched_title, @ai_title, 1000)`,
  ).run({
    session_id: id,
    cwd: null,
    project_group: null,
    first_prompt: null,
    enriched_title: null,
    ai_title: null,
    ...fields,
  });
}

async function search(q: string): Promise<string[]> {
  const res = await app.request(`/api/sessions?q=${encodeURIComponent(q)}`);
  const body = (await res.json()) as SessionsResponse;
  return body.sessions.map((s) => s.sessionId).sort();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-routes-"));
  // Keep the test off the developer's own ~/.claude and ~/.config.
  vars["CLAUDE_DIR"] = join(root, "claude");
  vars["CSV_CONFIG"] = join(root, "config.json");
  db = openDb(join(root, "index.db"));
  app = createRoutes(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
  delete vars["CLAUDE_DIR"];
  delete vars["CSV_CONFIG"];
});

describe("GET /api/sessions?q", () => {
  it("matches the enriched title, which is the title the table actually shows", async () => {
    session("s-enriched", {
      enriched_title: "YIG-2363 · Review PR HeyRevia/ace No. 2405",
      first_prompt: "Your assigned issue ID is: 0b1e…",
    });
    session("s-other", { enriched_title: "YIG-1 · Fix the flaky test" });
    expect(await search("Review PR")).toEqual(["s-enriched"]);
  });

  it("matches cwd, group, ai title and prompt too", async () => {
    session("s-cwd", { cwd: "/srv/needle-repo" });
    session("s-group", { project_group: "acme/needle" });
    session("s-ai", { ai_title: "A needle in the haystack" });
    session("s-prompt", { first_prompt: "please find the needle" });
    session("s-none", { cwd: "/srv/other" });
    expect(await search("needle")).toEqual(["s-ai", "s-cwd", "s-group", "s-prompt"]);
  });

  it("takes LIKE wildcards in the query literally", async () => {
    session("s-literal", { ai_title: "context at 100% of the window" });
    session("s-decoy", { ai_title: "context at 100 tokens" });
    expect(await search("100%")).toEqual(["s-literal"]);
  });
});
