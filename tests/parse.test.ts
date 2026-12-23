import { mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseFile } from "../src/server/parse.js";

function tmpFile(name: string, lines: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "csv-test-"));
  const path = join(dir, name);
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return path;
}

const assistantLine = (id: string, ts: string, usage: Record<string, number>) => ({
  type: "assistant",
  timestamp: ts,
  sessionId: "s1",
  cwd: "/tmp/demo",
  version: "2.1.0",
  requestId: `req-${id}`,
  message: {
    id,
    model: "claude-opus-5",
    usage: {
      input_tokens: usage["input"] ?? 0,
      cache_read_input_tokens: usage["cacheRead"] ?? 0,
      cache_creation_input_tokens: usage["cacheCreation"] ?? 0,
      output_tokens: usage["output"] ?? 0,
    },
    stop_reason: "end_turn",
  },
});

describe("parseFile", () => {
  it("counts one API call per message.id, not per line", () => {
    // A single response is written once per content block, each repeating the full usage.
    const path = tmpFile("dupe.jsonl", [
      assistantLine("msg-1", "2026-09-01T10:00:00.000Z", { input: 5, cacheRead: 100, cacheCreation: 20, output: 30 }),
      assistantLine("msg-1", "2026-09-01T10:00:01.000Z", { input: 5, cacheRead: 100, cacheCreation: 20, output: 30 }),
      assistantLine("msg-1", "2026-09-01T10:00:02.000Z", { input: 5, cacheRead: 100, cacheCreation: 20, output: 30 }),
      assistantLine("msg-2", "2026-09-01T10:00:03.000Z", { input: 5, cacheRead: 200, cacheCreation: 0, output: 10 }),
    ]);
    const delta = parseFile(path, 0, null, 300);
    expect(delta.requests).toHaveLength(2);
    expect(delta.requests.reduce((n, r) => n + r.outputTokens, 0)).toBe(40);
  });

  it("keeps <synthetic> records out of requests, and API errors for the context plot", () => {
    const synthetic = (id: string, ts: string, text: string, isApiErrorMessage: boolean) => ({
      ...assistantLine(id, ts, {}),
      isApiErrorMessage,
      message: { id, model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: "text", text }] },
    });
    const path = tmpFile("synthetic.jsonl", [
      assistantLine("m1", "2026-09-01T10:00:00.000Z", { input: 5, cacheRead: 1000, output: 10 }),
      synthetic("s1", "2026-09-01T10:00:01.000Z", "No response requested.", false),
      synthetic("s2", "2026-09-01T10:00:02.000Z", "API Error: 529 Overloaded.", true),
    ]);
    const delta = parseFile(path, 0, null, 300);
    expect(delta.requests.map((r) => r.messageId)).toEqual(["m1"]);
    expect(delta.apiErrors).toEqual([{ messageId: "s2", ts: Date.parse("2026-09-01T10:00:02.000Z"), text: "API Error: 529 Overloaded." }]);
    // Synthetic records still count as activity: the session was open when they were written.
    expect(delta.lastTs).toBe(Date.parse("2026-09-01T10:00:02.000Z"));
  });

  it("computes context tokens as input + cache_read + cache_creation", () => {
    const path = tmpFile("ctx.jsonl", [
      assistantLine("m1", "2026-09-01T10:00:00.000Z", { input: 2, cacheRead: 26371, cacheCreation: 13277, output: 379 }),
    ]);
    const delta = parseFile(path, 0, null, 300);
    expect(delta.requests[0]!.contextTokens).toBe(2 + 26371 + 13277);
  });

  it("keeps the billing details that change a request's price", () => {
    const priced = assistantLine("m1", "2026-09-01T10:00:00.000Z", { cacheCreation: 1000 });
    Object.assign(priced.message.usage, {
      cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 600 },
      server_tool_use: { web_search_requests: 3 },
      speed: "fast",
      inference_geo: "us",
    });
    const path = tmpFile("billing.jsonl", [
      { ...priced, effort: "medium", perTurnEffort: "high" },
      { ...assistantLine("m2", "2026-09-01T10:00:01.000Z", { cacheCreation: 500 }), effort: "low" },
    ]);
    const [first, second] = parseFile(path, 0, null, 300).requests;
    expect(first).toMatchObject({ cacheCreation5m: 400, cacheCreation1h: 600, webSearchRequests: 3, speed: "fast", inferenceGeo: "us", effort: "high" });
    // No TTL breakdown: every write is the API's default 5-minute TTL.
    expect(second).toMatchObject({ cacheCreation5m: 500, cacheCreation1h: 0, webSearchRequests: 0, speed: null, inferenceGeo: null, effort: "low" });
  });

  it("counts sdk prompts as user turns and ignores tool-result records", () => {
    const path = tmpFile("turns.jsonl", [
      { type: "user", timestamp: "2026-09-01T10:00:00.000Z", promptSource: "sdk", message: { content: "do the thing" } },
      { type: "user", timestamp: "2026-09-01T10:00:01.000Z", message: { content: [{ type: "text", text: "tool result" }] } },
      { type: "user", timestamp: "2026-09-01T10:00:02.000Z", promptSource: "typed", message: { content: "again" } },
    ]);
    const delta = parseFile(path, 0, null, 300);
    expect(delta.turnIds).toHaveLength(2);
    expect(delta.firstPrompt).toBe("do the thing");
  });

  it("does not count automatic messages as user turns", () => {
    const user = (extra: Record<string, unknown>) => ({ type: "user", timestamp: "2026-09-01T10:00:00.000Z", message: { content: "x" }, ...extra });
    const path = tmpFile("automatic.jsonl", [
      user({ promptSource: "sdk", origin: { kind: "task-notification" } }),
      user({ promptSource: "system", origin: { kind: "task-notification" } }),
      user({ promptSource: "system", isMeta: true, origin: { kind: "peer" } }),
      user({ promptSource: "sdk", isMeta: true }),
      user({ promptSource: "sdk", origin: { kind: "human" }, message: { content: "Fix the header" } }),
      user({ promptSource: "slash" }),
    ]);
    const delta = parseFile(path, 0, null, 300);
    expect(delta.turnIds).toHaveLength(2);
    expect(delta.firstPrompt).toBe("Fix the header");
  });

  it("resumes from a byte offset without double counting", () => {
    const path = tmpFile("resume.jsonl", [assistantLine("m1", "2026-09-01T10:00:00.000Z", { output: 5 })]);
    const first = parseFile(path, 0, null, 300);
    expect(first.requests).toHaveLength(1);

    appendFileSync(path, JSON.stringify(assistantLine("m2", "2026-09-01T10:00:10.000Z", { output: 7 })) + "\n");
    const second = parseFile(path, first.bytesParsed, first.lastTs, 300);
    expect(second.requests).toHaveLength(1);
    expect(second.requests[0]!.messageId).toBe("m2");
  });

  it("stops at the last complete line when a record is half-written", () => {
    const path = tmpFile("partial.jsonl", [assistantLine("m1", "2026-09-01T10:00:00.000Z", { output: 1 })]);
    appendFileSync(path, '{"type":"assistant","message":{"id":"m2"');
    const delta = parseFile(path, 0, null, 300);
    expect(delta.requests).toHaveLength(1);

    // Completing the line makes it visible on the next pass, exactly once.
    appendFileSync(path, ',"model":"m"},"timestamp":"2026-09-01T10:00:05.000Z"}\n');
    const next = parseFile(path, delta.bytesParsed, delta.lastTs, 300);
    expect(next.requests.map((r) => r.messageId)).toEqual(["m2"]);
  });

  it("counts only gaps under the active threshold as active time", () => {
    const path = tmpFile("active.jsonl", [
      assistantLine("m1", "2026-09-01T10:00:00.000Z", {}),
      assistantLine("m2", "2026-09-01T10:00:30.000Z", {}), // +30s, counted
      assistantLine("m3", "2026-09-01T12:00:00.000Z", {}), // ~2h idle, not counted
      assistantLine("m4", "2026-09-01T12:00:10.000Z", {}), // +10s, counted
    ]);
    const delta = parseFile(path, 0, null, 300);
    expect(Math.round(delta.activeSecondsDelta)).toBe(40);
  });

  it("survives a corrupt line", () => {
    const dir = mkdtempSync(join(tmpdir(), "csv-test-"));
    const path = join(dir, "corrupt.jsonl");
    writeFileSync(
      path,
      [
        JSON.stringify(assistantLine("m1", "2026-09-01T10:00:00.000Z", { output: 1 })),
        "{not json at all",
        JSON.stringify(assistantLine("m2", "2026-09-01T10:00:01.000Z", { output: 2 })),
      ].join("\n") + "\n",
    );
    const delta = parseFile(path, 0, null, 300);
    expect(delta.requests).toHaveLength(2);
  });

  it("records which session, coordinator and project a transcript came from", () => {
    const user = (content: string, extra: Record<string, unknown>) => ({
      type: "user", timestamp: "2026-09-01T10:00:00.000Z", sessionId: "s1", message: { content }, ...extra,
    });
    const path = tmpFile("origin.jsonl", [
      { type: "derived-from", sessionId: "s1", sessions: [{ type: "launch", id: "parent-1", via: "subprocess" }] },
      // Resumed from another session later; the first is still the one that started it.
      { type: "derived-from", sessionId: "s1", sessions: [{ type: "launch", id: "parent-2", via: "subprocess" }] },
      { type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: ["Intro", '## Where\n\nProject: "Site redesign" (id: `chan_01x`)\n'] } },
      user('<relay from="coordinator" session="session_01A" reason="spawn"><note>Take this</note></relay>', { isMeta: true, promptSource: "system" }),
      user("Redesign the site", { promptSource: "sdk" }),
      { type: "custom-title", sessionId: "s1", customTitle: "Redesign" },
    ]);
    const d = parseFile(path, 0, null, 300);
    expect(d).toMatchObject({
      parentSessionId: "parent-1", coordinatorId: "session_01A", customTitle: "Redesign",
      firstPrompt: "Redesign the site", project: { id: "chan_01x", name: "Site redesign" },
    });
    expect(d.introPrompt).toContain("Take this");
  });

});
