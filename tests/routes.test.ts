import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type DB } from "../src/server/db.js";
import { createRoutes } from "../src/server/routes.js";
import type { LineageResponse, SessionDetailResponse, SessionsResponse } from "../src/shared/types.js";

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

describe("session relationships", () => {
  const link = (id: string, fields: { parent?: string; coordinator?: string; at?: number }) => {
    session(id, { ai_title: id });
    db.prepare("UPDATE session SET parent_session_id = ?, coordinator_id = ?, last_activity_at = ? WHERE session_id = ?").run(
      fields.parent ?? null, fields.coordinator ?? null, fields.at ?? 1000, id,
    );
  };
  const get = async <T>(url: string): Promise<T> => (await (await app.request(url)).json()) as T;

  beforeEach(() => {
    link("root", { at: 10 });
    link("child", { parent: "root", at: 20 });
    link("grandchild", { parent: "child", at: 2000 });
    link("sibling", { parent: "root", at: 20 });
    link("thread", { coordinator: "session_01A", at: 2000 });
    link("alone", { at: 2000 });
  });

  it("returns the filtered-out ancestors of each listed session", async () => {
    const r = await get<SessionsResponse>("/api/sessions?q=grandchild");
    expect(r.sessions.map((s) => s.sessionId)).toEqual(["grandchild"]);
    expect(r.ancestors.map((s) => s.sessionId)).toEqual(["child", "root"]);
    // The whole count, though the filter shows one of them.
    expect(r.ancestors.map((s) => s.startedCount)).toEqual([1, 2]);
  });

  it("returns a session's parent and children", async () => {
    const r = await get<SessionDetailResponse>("/api/sessions/child");
    expect(r.parent?.sessionId).toBe("root");
    expect(r.children.map((s) => s.sessionId)).toEqual(["grandchild"]);
  });

  it("says what each child ran as, with its agents", async () => {
    const request = db.prepare("INSERT INTO request (message_id, session_id, agent_id, source_file, ts, model, effort, cost_usd) VALUES (?, ?, ?, 'f', 1, 'm', ?, ?)");
    request.run("1", "grandchild", null, "high", 2);
    request.run("2", "grandchild", "a", "low", 1);
    request.run("3", "sibling", null, "high", 5);
    const r = await get<SessionDetailResponse>("/api/sessions/child");
    expect(r.children[0]!.usage.map((u) => [u.effort, u.apiCalls, u.costUsd]).sort()).toEqual([["high", 1, 2], ["low", 1, 1]]);
  });

  it("completes the family of anything in range, and counts what has no link", async () => {
    const r = await get<LineageResponse>("/api/lineage?from=1500");
    expect(r.sessions.map((s) => s.sessionId).sort()).toEqual(["child", "grandchild", "root", "sibling", "thread"]);
    expect(r.unlinked).toBe(1);

    const all = await get<LineageResponse>("/api/lineage?from=1500&unlinked=1");
    expect(all.sessions).toHaveLength(r.sessions.length + 1);
    expect(all.unlinked).toBe(1);
  });

  it("survives a missing parent and a cycle", async () => {
    link("orphan", { parent: "deleted" });
    link("a", { parent: "b" });
    link("b", { parent: "a" });
    expect((await get<SessionsResponse>("/api/sessions?q=orphan")).ancestors).toEqual([]);
    expect((await get<LineageResponse>("/api/lineage")).sessions.map((s) => s.sessionId)).toEqual(expect.arrayContaining(["orphan", "a", "b"]));
  });
});
