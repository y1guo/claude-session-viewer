import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { messageHash } from "../src/server/deep/parser.js";

interface Reply {
  id: string;
  at: number;
  blocks: Record<string, unknown>[];
  model?: string;
  input?: number;
  read?: number;
  write?: number;
  output?: number;
}

/** Writes a transcript the way Claude Code does, recorded requests included. */
export class Transcript {
  private messages: string[] = [];
  private sent = 0;
  private request = 0;
  private uuid = 0;
  private shape = "";

  constructor(readonly path: string, readonly sessionId: string, private fields: Record<string, unknown> = {}) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }

  row(r: Record<string, unknown>): void {
    appendFileSync(this.path, `${JSON.stringify(r)}\n`);
  }

  private base(at: number): Record<string, unknown> {
    return { sessionId: this.sessionId, uuid: `${this.sessionId}-${this.uuid++}`, timestamp: new Date(at).toISOString(), cwd: "/work/shop", gitBranch: "main", version: "2.1.300", ...this.fields };
  }

  setup(system: string, tools: { name: string; description: string }[], hash = "shape-1"): void {
    this.shape = hash;
    this.row({ type: "api-request-shape", shapeHash: hash, shape: { system: [{ type: "text", text: system }], tools } });
  }

  user(content: unknown, at: number, fields: Record<string, unknown> = {}): void {
    this.row({ type: "user", ...this.base(at), message: { role: "user", content }, ...fields });
    this.messages.push(messageHash({ role: "user", content }));
  }

  prompt(text: string, at: number, fields: Record<string, unknown> = {}): void {
    this.user([{ type: "text", text }], at, { promptSource: "typed", ...fields });
  }

  result(id: string, text: string, at: number, error = false): void {
    this.user([{ type: "tool_result", tool_use_id: id, content: text, ...(error ? { is_error: true } : {}) }], at);
  }

  /** One reply: the request that led to it, then a line per block, each repeating the whole usage. */
  reply(r: Reply): void {
    const ref = `r${++this.request}`;
    this.row({ type: "api-request", id: ref, base: this.request > 1 ? `r${this.request - 1}` : null, keep: this.sent, tail: this.messages.slice(this.sent), shapeHash: this.shape, timestamp: new Date(r.at - 2_000).toISOString() });
    this.sent = this.messages.length;
    const usage = {
      input_tokens: r.input ?? 0, cache_read_input_tokens: r.read ?? 0, cache_creation_input_tokens: r.write ?? 0,
      cache_creation: { ephemeral_1h_input_tokens: r.write ?? 0, ephemeral_5m_input_tokens: 0 }, output_tokens: r.output ?? 0,
    };
    r.blocks.forEach((block, i) => this.row({ type: "assistant", ...this.base(r.at + i * 100), requestRef: ref, message: { id: r.id, role: "assistant", model: r.model ?? "claude-opus-5", content: [block], stop_reason: "end_turn", usage } }));
    this.messages.push(messageHash({ role: "assistant", content: r.blocks }));
  }

  compact(summary: string, at: number): void {
    this.row({ type: "system", subtype: "compact_boundary", ...this.base(at), compactMetadata: { trigger: "auto", preTokens: 100_000 } });
    this.messages = [];
    this.sent = 0;
    this.user([{ type: "text", text: `This session is being continued from a previous conversation. ${summary}` }], at, { isCompactSummary: true });
  }
}
