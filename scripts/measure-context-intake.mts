/**
 * What actually fills the context window? Attributes every tool_result's bytes to the
 * tool that produced it (via tool_use_id), so "token usage investigation" has numbers
 * behind it. Read-only on ~/.claude.
 *
 *   tsx scripts/measure-context-intake.mts
 */
import { createReadStream, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { projectsDir } from "../src/server/paths.js";

const mb = (b: number): string => (b / 1024 / 1024).toFixed(1);
/** Rough but consistent: ~4 bytes per token for English + code. Only used for scale. */
const toks = (b: number): number => Math.round(b / 4);

function transcripts(root: string): string[] {
  const out: string[] = [];
  (function walk(dir: string): void {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl")) out.push(p);
    }
  })(root);
  return out;
}

interface Stat {
  calls: number;
  bytes: number;
  max: number;
}
const byTool = new Map<string, Stat>();
const bump = (name: string, bytes: number): void => {
  const s = byTool.get(name) ?? { calls: 0, bytes: 0, max: 0 };
  s.calls++;
  s.bytes += bytes;
  s.max = Math.max(s.max, bytes);
  byTool.set(name, s);
};

let userBytes = 0;
let asstBytes = 0;
let orphanBytes = 0;
/** Per-session tool-result bytes, to see how concentrated the problem is. */
const perSession = new Map<string, number>();

for (const f of transcripts(projectsDir())) {
  // tool_use_id -> tool name, within one transcript.
  const names = new Map<string, string>();
  const rl = createInterface({ input: createReadStream(f), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const content = (r["message"] as { content?: unknown } | undefined)?.content;
    const sid = String(r["sessionId"] ?? "?");

    if (r["type"] === "assistant" && Array.isArray(content)) {
      for (const b of content as Record<string, unknown>[]) {
        if (b["type"] === "tool_use" && typeof b["id"] === "string") names.set(b["id"], String(b["name"] ?? "?"));
        else if (b["type"] === "text" && typeof b["text"] === "string") asstBytes += Buffer.byteLength(b["text"], "utf8");
      }
    } else if (r["type"] === "user") {
      if (r["promptSource"] !== undefined) {
        const t = typeof content === "string" ? content : JSON.stringify(content ?? "");
        userBytes += Buffer.byteLength(t, "utf8");
        continue;
      }
      const blocks = Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
      for (const b of blocks) {
        if (b["type"] !== "tool_result") continue;
        const c = b["content"];
        const bytes = Buffer.byteLength(typeof c === "string" ? c : JSON.stringify(c ?? ""), "utf8");
        const id = typeof b["tool_use_id"] === "string" ? b["tool_use_id"] : "";
        const name = names.get(id);
        if (name) bump(name, bytes);
        else orphanBytes += bytes;
        perSession.set(sid, (perSession.get(sid) ?? 0) + bytes);
      }
    }
  }
}

const total = [...byTool.values()].reduce((a, s) => a + s.bytes, 0) + orphanBytes;
console.log(`tool results ${mb(total)} MB | assistant text ${mb(asstBytes)} MB | user prompts ${mb(userBytes)} MB`);
console.log(`\ncontext intake by tool (${mb(total)} MB total, ~${(toks(total) / 1e6).toFixed(1)}M tokens)\n`);
console.log("  tool              calls   total MB   share   avg KB   worst KB");
for (const [name, s] of [...byTool.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 12)) {
  console.log(
    `  ${name.padEnd(16)} ${String(s.calls).padStart(6)} ${mb(s.bytes).padStart(10)} ${((s.bytes / total) * 100).toFixed(1).padStart(6)}% ${(s.bytes / s.calls / 1024).toFixed(1).padStart(8)} ${(s.max / 1024).toFixed(0).padStart(10)}`,
  );
}
if (orphanBytes > 0) console.log(`  ${"(unmatched id)".padEnd(16)} ${"".padStart(6)} ${mb(orphanBytes).padStart(10)}`);

const sorted = [...perSession.values()].sort((a, b) => b - a);
const sum = sorted.reduce((a, b) => a + b, 0);
const top1 = sorted.slice(0, Math.ceil(sorted.length * 0.01)).reduce((a, b) => a + b, 0);
console.log(
  `\nconcentration: ${sorted.length} sessions, top 1% hold ${((top1 / sum) * 100).toFixed(0)}% of tool-result bytes; median ${((sorted[Math.floor(sorted.length / 2)] ?? 0) / 1024).toFixed(0)} KB, worst ${mb(sorted[0] ?? 0)} MB`,
);
