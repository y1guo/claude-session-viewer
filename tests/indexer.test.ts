import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, recomputeBoilerplate, getBoilerplate, type DB } from "../src/server/db.js";
import { titleFor } from "../src/server/title.js";
import { indexOnce, indexSessions } from "../src/server/indexer.js";
import { defaultConfig, type Config } from "../src/server/config.js";

let root: string;
let db: DB;

const env = process.env;

function line(o: unknown): string {
  return JSON.stringify(o) + "\n";
}

function userTurn(sessionId: string, ts: string, text: string, promptSource: string | null = "typed") {
  return {
    type: "user",
    timestamp: ts,
    sessionId,
    cwd: "/srv/demo-repo",
    ...(promptSource ? { promptSource } : {}),
    message: { content: text },
  };
}

function assistant(sessionId: string, id: string, ts: string, ctx: number, output = 10) {
  return {
    type: "assistant",
    timestamp: ts,
    sessionId,
    cwd: `/srv/demo-repo`,
    message: {
      id,
      model: "claude-opus-5",
      usage: { input_tokens: 1, cache_read_input_tokens: ctx - 1, cache_creation_input_tokens: 0, output_tokens: output },
    },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "csv-idx-"));
  mkdirSync(join(root, "projects", "-srv-demo-repo"), { recursive: true });
  env["CLAUDE_DIR"] = root;
  db = openDb(join(root, "index.db"));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
  delete env["CLAUDE_DIR"];
});

const projectDir = () => join(root, "projects", "-srv-demo-repo");

describe("indexOnce", () => {
  it("indexes a session and its subagents, keeping own and rollup totals distinct", () => {
    const sessionId = "sess-1";
    writeFileSync(
      join(projectDir(), `${sessionId}.jsonl`),
      line({ type: "user", timestamp: "2026-09-01T10:00:00.000Z", sessionId, cwd: "/srv/demo-repo", promptSource: "typed", message: { content: "hello" } }) +
        line(assistant(sessionId, "m1", "2026-09-01T10:00:01.000Z", 1000)) +
        line(assistant(sessionId, "m1", "2026-09-01T10:00:02.000Z", 1000)) + // duplicate block
        line(assistant(sessionId, "m2", "2026-09-01T10:00:03.000Z", 5000)),
    );

    const agentDir = join(projectDir(), sessionId, "subagents");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, "agent-aaa.jsonl"),
      line(assistant(sessionId, "a1", "2026-09-01T10:00:04.000Z", 900)),
    );
    writeFileSync(
      join(agentDir, "agent-aaa.meta.json"),
      JSON.stringify({ agentType: "Explore", description: "look around", spawnDepth: 1 }),
    );

    indexOnce(db, defaultConfig);

    const row = db.prepare("SELECT * FROM session WHERE session_id = ?").get(sessionId) as Record<string, number | string>;
    expect(row["api_calls"]).toBe(2); // deduped, subagent excluded
    expect(row["peak_context"]).toBe(5000);
    expect(row["user_turns"]).toBe(1);
    expect(row["rollup_calls"]).toBe(3); // includes the subagent
    expect(row["agent_count"]).toBe(1);
    expect(row["project_group"]).toBe("demo-repo");

    const agent = db.prepare("SELECT * FROM agent WHERE agent_id = ?").get("aaa") as Record<string, unknown>;
    expect(agent["agent_type"]).toBe("Explore");
    expect(agent["api_calls"]).toBe(1);
  });

  it("prices each request at its own model, splitting own and rollup cost", () => {
    const sessionId = "sess-cost";
    const priced = (id: string, ts: string, model: string, usage: Record<string, unknown>) => {
      const rec = assistant(sessionId, id, ts, 0);
      rec.message.model = model;
      rec.message.usage = { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0, ...usage } as never;
      return rec;
    };
    writeFileSync(
      join(projectDir(), `${sessionId}.jsonl`),
      line(priced("m1", "2026-09-01T10:00:01.000Z", "claude-opus-5", { input_tokens: 1_000_000 })) + // $5
        line(priced("m2", "2026-09-01T10:00:02.000Z", "claude-haiku-4-5", { output_tokens: 1_000_000 })), // $5
    );
    const agentDir = join(projectDir(), sessionId, "subagents");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, "agent-fab.jsonl"),
      line(
        priced("a1", "2026-09-01T10:00:03.000Z", "claude-fable-5-1", {
          cache_read_input_tokens: 1_000_000, // $0.25 at Fable 5.1's 0.025x
          cache_creation_input_tokens: 1_000_000,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000_000 }, // $20 at 2x
        }),
      ),
    );

    indexOnce(db, defaultConfig);
    const cost = () =>
      db.prepare("SELECT cost_usd, rollup_cost_usd FROM session WHERE session_id = ?").get(sessionId) as {
        cost_usd: number;
        rollup_cost_usd: number;
      };
    expect(cost().cost_usd).toBeCloseTo(10, 5);
    expect(cost().rollup_cost_usd).toBeCloseTo(30.25, 5);

    // A changed price table re-prices what is already stored.
    const cfg: Config = { ...defaultConfig, modelPricing: { "claude-haiku-4-5": { input: 1, output: 10 } } };
    indexOnce(db, cfg);
    expect(cost().cost_usd).toBeCloseTo(15, 5);
    expect(cost().rollup_cost_usd).toBeCloseTo(35.25, 5);
  });

  it("picks up appended records without re-counting old ones", () => {
    const sessionId = "sess-2";
    const path = join(projectDir(), `${sessionId}.jsonl`);
    writeFileSync(path, line(assistant(sessionId, "m1", "2026-09-01T10:00:00.000Z", 100)));
    indexOnce(db, defaultConfig);

    appendFileSync(path, line(assistant(sessionId, "m2", "2026-09-01T10:00:05.000Z", 200)));
    const second = indexOnce(db, defaultConfig);
    expect(second.parsed).toBe(1);

    const row = db.prepare("SELECT api_calls, peak_context FROM session WHERE session_id = ?").get(sessionId) as {
      api_calls: number;
      peak_context: number;
    };
    expect(row.api_calls).toBe(2);
    expect(row.peak_context).toBe(200);
  });

  it("skips unchanged files on a repeat pass", () => {
    writeFileSync(join(projectDir(), "sess-3.jsonl"), line(assistant("sess-3", "m1", "2026-09-01T10:00:00.000Z", 10)));
    indexOnce(db, defaultConfig);
    expect(indexOnce(db, defaultConfig).parsed).toBe(0);
  });

  it("prunes a session whose transcript is deleted", () => {
    const path = join(projectDir(), "sess-4.jsonl");
    writeFileSync(path, line(assistant("sess-4", "m1", "2026-09-01T10:00:00.000Z", 10)));
    indexOnce(db, defaultConfig);
    expect(db.prepare("SELECT COUNT(*) AS n FROM session").get()).toEqual({ n: 1 });

    rmSync(path);
    const result = indexOnce(db, defaultConfig);
    expect(result.removed).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM session").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM request").get()).toEqual({ n: 0 });
  });

  it("resets accumulated turns and active time when a transcript is rewritten", () => {
    // forgetFile clears request rows, but user_turns / active_seconds are accumulated per
    // parse rather than recomputed, so they must be reset explicitly or the re-parse adds
    // to stale totals.
    const path = join(projectDir(), "sess-acc.jsonl");
    writeFileSync(
      path,
      line(userTurn("sess-acc", "2026-09-01T10:00:00.000Z", "one")) +
        line(userTurn("sess-acc", "2026-09-01T10:00:30.000Z", "two")),
    );
    indexOnce(db, defaultConfig);

    writeFileSync(path, line(userTurn("sess-acc", "2026-09-01T11:00:00.000Z", "only")));
    indexOnce(db, defaultConfig);

    const row = db.prepare("SELECT user_turns, active_seconds FROM session WHERE session_id='sess-acc'").get() as {
      user_turns: number;
      active_seconds: number;
    };
    expect(row.user_turns).toBe(1);
    expect(row.active_seconds).toBe(0);
  });

  it("counts a replayed prompt once, also when the replay is appended later", () => {
    const path = join(projectDir(), "sess-replay.jsonl");
    const one = line({ ...userTurn("sess-replay", "2026-09-01T10:00:00.000Z", "one"), uuid: "u1" });
    const two = line({ ...userTurn("sess-replay", "2026-09-01T10:01:00.000Z", "two"), uuid: "u2" });
    const turns = () => (db.prepare("SELECT user_turns AS n FROM session WHERE session_id='sess-replay'").get() as { n: number }).n;
    writeFileSync(path, one + one);
    indexOnce(db, defaultConfig);
    expect(turns()).toBe(1);

    writeFileSync(path, one + one + one + two);
    indexOnce(db, defaultConfig);
    expect(turns()).toBe(2);

    // A rewrite starts over, so the ids seen before must not hide the prompts.
    writeFileSync(path, one);
    indexOnce(db, defaultConfig);
    expect(turns()).toBe(1);
  });

  it("counts nothing from a file that fails partway, and all of it on the retry", () => {
    const path = join(projectDir(), "sess-retry.jsonl");
    writeFileSync(
      path,
      line({ ...userTurn("sess-retry", "2026-09-01T10:00:00.000Z", "one"), uuid: "u1" }) +
        line({ ...userTurn("sess-retry", "2026-09-01T10:00:30.000Z", "two"), uuid: "u2" }),
    );
    const read = () => db.prepare("SELECT user_turns, active_seconds FROM session WHERE session_id='sess-retry'").get();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The last write for a file, so everything before it has already happened.
    db.exec("CREATE TRIGGER fail BEFORE INSERT ON file BEGIN SELECT RAISE(ABORT, 'disk'); END");
    indexOnce(db, defaultConfig);
    expect(read()).toBeUndefined();

    db.exec("DROP TRIGGER fail");
    indexOnce(db, defaultConfig);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(read()).toEqual({ user_turns: 2, active_seconds: 30 });
  });

  it("counts each minute of active time once when records are out of time order", () => {
    const path = join(projectDir(), "sess-order.jsonl");
    const at = (time: string) => line(userTurn("sess-order", `2026-09-01T${time}.000Z`, "x", null));
    const active = () => (db.prepare("SELECT active_seconds AS s FROM session WHERE session_id='sess-order'").get() as { s: number }).s;
    // 10:03 is written late, and joins two gaps that are each under five minutes.
    const start = at("10:00:00") + at("10:06:00") + at("10:03:00") + at("10:07:00");
    writeFileSync(path, start);
    indexOnce(db, defaultConfig);
    expect(active()).toBe(420);

    // An older record appended alone must not move the clock back for the next one.
    writeFileSync(path, start + at("10:05:00"));
    indexOnce(db, defaultConfig);
    writeFileSync(path, start + at("10:05:00") + at("10:08:00"));
    indexOnce(db, defaultConfig);
    expect(active()).toBe(480);
  });

  it("keeps parts of a second, so many small appends add up to the right active time", () => {
    const path = join(projectDir(), "sess-small.jsonl");
    let text = "";
    for (const time of ["10:00:00.000", "10:00:00.400", "10:00:00.800", "10:00:01.200", "10:00:01.600", "10:00:02.000"]) {
      text += line(userTurn("sess-small", `2026-09-01T${time}Z`, "x", null));
      writeFileSync(path, text);
      indexOnce(db, defaultConfig);
    }
    const row = db.prepare("SELECT active_seconds AS s FROM session WHERE session_id='sess-small'").get() as { s: number };
    expect(row.s).toBeCloseTo(2);
  });

  it("treats a backwards mtime as a rewrite, not an append", () => {
    const path = join(projectDir(), "sess-mt.jsonl");
    writeFileSync(path, line(assistant("sess-mt", "old1", "2026-09-01T10:00:00.000Z", 100)));
    indexOnce(db, defaultConfig);

    // Same size, older mtime — a restore-from-backup. The bytes are different.
    writeFileSync(path, line(assistant("sess-mt", "new1", "2026-09-01T09:00:00.000Z", 100)));
    utimesSync(path, new Date(Date.now() - 86_400_000), new Date(Date.now() - 86_400_000));
    indexOnce(db, defaultConfig);

    const ids = (db.prepare("SELECT message_id FROM request WHERE session_id='sess-mt'").all() as {
      message_id: string;
    }[]).map((r) => r.message_id);
    expect(ids).toEqual(["new1"]);
  });

  it("derives start and last activity from every record, not just assistant ones", () => {
    // A session whose tail is tool results is still active then; taking MIN/MAX over the
    // request table alone loses that (design section 5).
    writeFileSync(
      join(projectDir(), "sess-ts.jsonl"),
      line(userTurn("sess-ts", "2026-09-01T10:00:00.000Z", "hi")) +
        line(assistant("sess-ts", "m1", "2026-09-01T10:00:30.000Z", 100)) +
        line(userTurn("sess-ts", "2026-09-01T10:05:00.000Z", "tool result", null)),
    );
    indexOnce(db, defaultConfig);
    const row = db.prepare("SELECT started_at, last_activity_at FROM session WHERE session_id='sess-ts'").get() as {
      started_at: number;
      last_activity_at: number;
    };
    expect(row.started_at).toBe(Date.parse("2026-09-01T10:00:00.000Z"));
    expect(row.last_activity_at).toBe(Date.parse("2026-09-01T10:05:00.000Z"));
  });

  it("dates a session by its prompt before any reply arrives", () => {
    writeFileSync(join(projectDir(), "sess-new.jsonl"), line(userTurn("sess-new", "2026-09-01T10:00:00.000Z", "just started")));
    indexOnce(db, defaultConfig);
    const row = db.prepare("SELECT last_activity_at FROM session WHERE session_id='sess-new'").get() as {
      last_activity_at: number | null;
    };
    expect(row.last_activity_at).toBe(Date.parse("2026-09-01T10:00:00.000Z"));
  });

  it("leaves last activity NULL, not 0, when no record has a date", () => {
    writeFileSync(join(projectDir(), "sess-undated.jsonl"), line({ type: "user", sessionId: "sess-undated", message: { content: "hello" } }));
    indexOnce(db, defaultConfig);
    expect(db.prepare("SELECT last_activity_at AS at FROM session WHERE session_id='sess-undated'").get()).toEqual({ at: null });
  });

  it("skips an unreadable file instead of losing the whole pass", () => {
    writeFileSync(join(projectDir(), "sess-ok.jsonl"), line(assistant("sess-ok", "m1", "2026-09-01T10:00:00.000Z", 10)));
    mkdirSync(join(projectDir(), "sess-dir.jsonl")); // a directory where a transcript is expected
    const result = indexOnce(db, defaultConfig);
    expect(result.parsed).toBeGreaterThanOrEqual(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM session WHERE session_id='sess-ok'").get()).toEqual({ n: 1 });
  });

  it("removes subagent rows when the parent transcript is deleted", () => {
    const sessionId = "sess-orphan";
    const path = join(projectDir(), `${sessionId}.jsonl`);
    writeFileSync(path, line(assistant(sessionId, "m1", "2026-09-01T10:00:00.000Z", 10)));
    const agentDir = join(projectDir(), sessionId, "subagents");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "agent-orph.jsonl"), line(assistant(sessionId, "a1", "2026-09-01T10:00:01.000Z", 20)));
    indexOnce(db, defaultConfig);
    expect(db.prepare("SELECT COUNT(*) AS n FROM agent").get()).toEqual({ n: 1 });

    rmSync(path);
    rmSync(join(projectDir(), sessionId), { recursive: true, force: true });
    indexOnce(db, defaultConfig);
    expect(db.prepare("SELECT COUNT(*) AS n FROM agent").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM request").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM session").get()).toEqual({ n: 0 });
  });

  it("indexSessions picks up appends on the targeted live path", () => {
    const sessionId = "sess-live";
    const path = join(projectDir(), `${sessionId}.jsonl`);
    writeFileSync(path, line(assistant(sessionId, "l1", "2026-09-01T10:00:00.000Z", 100)));
    indexOnce(db, defaultConfig);

    appendFileSync(path, line(assistant(sessionId, "l2", "2026-09-01T10:00:05.000Z", 300)));
    const agentDir = join(projectDir(), sessionId, "subagents");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "agent-live.jsonl"), line(assistant(sessionId, "la1", "2026-09-01T10:00:06.000Z", 50)));

    const r = indexSessions(db, [sessionId], defaultConfig);
    expect(r.parsed).toBe(2); // the main transcript and the new subagent
    const row = db.prepare("SELECT api_calls, peak_context, rollup_calls FROM session WHERE session_id=?").get(sessionId) as {
      api_calls: number;
      peak_context: number;
      rollup_calls: number;
    };
    expect(row.api_calls).toBe(2);
    expect(row.peak_context).toBe(300);
    expect(row.rollup_calls).toBe(3);
  });

  it("re-reads a file that was rewritten smaller", () => {
    const path = join(projectDir(), "sess-5.jsonl");
    writeFileSync(
      path,
      line(assistant("sess-5", "m1", "2026-09-01T10:00:00.000Z", 100)) +
        line(assistant("sess-5", "m2", "2026-09-01T10:00:01.000Z", 200)),
    );
    indexOnce(db, defaultConfig);

    writeFileSync(path, line(assistant("sess-5", "m9", "2026-09-01T11:00:00.000Z", 50)));
    indexOnce(db, defaultConfig);
    const ids = (db.prepare("SELECT message_id FROM request").all() as { message_id: string }[]).map((r) => r.message_id);
    expect(ids).toEqual(["m9"]);
  });
});

describe("boilerplate detection", () => {
  it("flags an opening line shared by many sessions and leaves distinctive ones alone", () => {
    for (let i = 0; i < 20; i++) {
      const sessionId = `boiler-${i}`;
      writeFileSync(
        join(projectDir(), `${sessionId}.jsonl`),
        line({
          type: "user",
          timestamp: "2026-09-01T10:00:00.000Z",
          sessionId,
          cwd: "/srv/demo-repo",
          promptSource: "sdk",
          message: { content: `You are an automated agent.\nTask ${i}` },
        }),
      );
    }
    indexOnce(db, defaultConfig);
    recomputeBoilerplate(db);
    const boilerplate = getBoilerplate(db);
    expect(boilerplate.has("You are an automated agent.")).toBe(true);
    expect(boilerplate.has("Task 3")).toBe(false);
  });

  it("learns a line that differs only in an id, so the title is what someone wrote", () => {
    const prompt = (i: number): string => {
      const id = `01a2998f-3ec5-7830-8328-${String(i).padStart(12, "0")}`;
      return `Your issue is: ${id}\nRead the issue with \`tool get ${id} --json\` first.\n[NEW COMMENT]\n> Please fix item ${i}`;
    };
    for (let i = 0; i < 8; i++) db.prepare("INSERT INTO session (session_id, first_prompt) VALUES (?,?)").run(`s${i}`, prompt(i));
    recomputeBoilerplate(db);
    const inputs = { aiTitle: null, enrichedTitle: null, firstPrompt: prompt(3), prLink: null, cwd: null, sessionId: "s3" };
    expect(titleFor(inputs, defaultConfig, { boilerplate: getBoilerplate(db) })).toBe("Please fix item 3");
  });

  it("keeps a prompt as the title when an id is all that sets it apart", () => {
    const prompt = (i: number): string => `Review commit 3f2a9c1${i}`;
    for (let i = 0; i < 8; i++) db.prepare("INSERT INTO session (session_id, first_prompt) VALUES (?,?)").run(`s${i}`, prompt(i));
    recomputeBoilerplate(db);
    const inputs = { aiTitle: null, enrichedTitle: null, firstPrompt: prompt(3), prLink: null, cwd: "/w/app", sessionId: "s3" };
    expect(titleFor(inputs, defaultConfig, { boilerplate: getBoilerplate(db) })).toBe("Review commit 3f2a9c13");
  });

  it("drops a saved name that repeated the generated title once that title changes", () => {
    const sessionId = "sess-named";
    const path = join(projectDir(), `${sessionId}.jsonl`);
    const read = (): unknown => db.prepare("SELECT ai_title AS a, claude_name AS n FROM session WHERE session_id = ?").get(sessionId);
    const titled = (aiTitle: string): string => line({ type: "ai-title", sessionId, aiTitle });
    writeFileSync(path, line(userTurn(sessionId, "2026-09-01T10:00:00.000Z", "hello")) + titled("First"));
    indexOnce(db, defaultConfig);
    db.prepare("UPDATE session SET claude_name = 'First'").run();
    appendFileSync(path, titled("Second"));
    indexOnce(db, defaultConfig);
    expect(read()).toEqual({ a: "Second", n: null });
  });

  it("keeps titles from outside the transcripts when a schema change rebuilds the index", () => {
    const sessionId = "sess-enriched";
    writeFileSync(join(projectDir(), `${sessionId}.jsonl`), line(userTurn(sessionId, "2026-09-01T10:00:00.000Z", "hello")));
    indexOnce(db, defaultConfig);
    db.prepare("UPDATE session SET enriched_title = 'ABC-1 · Real title', enrich_key = 'k', enrich_attempted_at = 5, desktop_title = 'App title', claude_name = 'Name'").run();
    db.pragma("user_version = 1");
    db.close();
    db = openDb(join(root, "index.db"));
    indexOnce(db, defaultConfig);
    expect(db.prepare("SELECT enriched_title AS e, desktop_title AS d, claude_name AS n FROM session WHERE session_id = ?").get(sessionId)).toEqual({ e: "ABC-1 · Real title", d: "App title", n: "Name" });
  });
});
