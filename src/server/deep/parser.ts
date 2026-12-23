import type { DeepEvent, RebuildCause } from "../../shared/deep.js";
import { SYNTHETIC_MODEL, usageOf } from "../parse.js";
import { unwrapPrompt } from "../prompt.js";
import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";

/**
 * What fills a context window, in the order it is sent. Sizes are characters: the API reports
 * one exact token total per call, and that total is divided in proportion to these.
 */
const SYS = 0, TOOLS = 1, RULES = 2, YOU = 3, CLAUDE = 4, RES = 5;
export type Sizes = [number, number, number, number, number, number];
const none = (): Sizes => [0, 0, 0, 0, 0, 0];

/** Images are billed by their pixels, not their base64 length; this stands for a typical one. */
const IMAGE_CHARS = 5_000;
/** Rough characters per token, used only where a transcript has no recorded request. */
const CHARS_PER_TOKEN = 2.6;
/** A call counts as a rebuild when it re-sent most of a conversation this large or larger. */
const REBUILD_MIN = 20_000;
/** Rows kept in memory while waiting for the request that sends them. */
const PENDING_IN_MEMORY = 400;

export interface LineRow { n: number; off: number; len: number; kind: string; ts: number | null }
export interface MsgRow { idx: number; role: string; sizes: Sizes; lines: number[]; form: Form }
export interface ReqRow { idx: number; line: number; base: number | null; keep: number; tail: number[]; shape: string; missing: number }
export interface ShapeRow { hash: string; sys: number; tools: number; line: number; detail: [name: string, chars: number][] }
/** blob: the message as recorded. row(s): the transcript rows it was built from. */
type Form = "blob" | "rows" | "nothink";

export interface CallRow {
  seq: number; messageId: string; line: number; lastLine: number; req: number | null;
  start: number | null; ts: number; end: number; model: string | null; effort: string | null;
  input: number; read: number; w5: number; w1h: number; output: number; thinking: number;
  speed: string | null; geo: string | null; web: number;
  sizes: Sizes;
  /** Why most of the conversation was sent again instead of being read from the cache. */
  cause: RebuildCause | null;
  /** Idle ms before this call. */
  gap: number;
  say: string | null;
}

export interface ToolRow {
  id: string; name: string; label: string; seq: number; line: number; resultLine: number | null;
  start: number; end: number | null; outChars: number; error: boolean;
  /** Estimated tokens the result took up in the next call. */
  tokens: number | null;
}
export interface EventRow { line: number; kind: DeepEvent["kind"]; ts: number; seq: number; label: string }

/** Something loaded into the context besides the conversation: a CLAUDE.md, the skills list… */
export interface LoadRow { line: number; kind: string; name: string; chars: number }

/** Everything one read added or changed. */
export interface Batch {
  lines: LineRow[]; msgs: MsgRow[]; reqs: ReqRow[]; shapes: ShapeRow[];
  calls: Set<CallRow>; tools: Set<ToolRow>; events: EventRow[]; loads: LoadRow[];
}

interface Block { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown; is_error?: boolean }
interface Message { role: string; content: unknown }
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Rec = Record<string, any>;

/** JSON with keys sorted at every level, which is what Claude Code hashes a message as. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonical(x === undefined ? null : x)).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}
export const messageHash = (m: Message): string => createHash("sha256").update(canonical({ role: m.role, content: m.content })).digest("hex");

const blocksOf = (content: unknown): Block[] =>
  typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content.filter((b) => b && typeof b === "object") as Block[]) : [];

function contentChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return blocksOf(content).reduce((s, b) => s + (b.type === "image" || b.type === "document" ? IMAGE_CHARS : typeof b.text === "string" ? b.text.length : JSON.stringify(b).length), 0);
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
export const isSummary = (text: string): boolean => text.trimStart().startsWith("This session is being continued from a previous conversation");

export interface Part { layer: number; type: string; chars: number; name?: string; text: string; id?: string }

/** Split one message into the parts that belong to different layers. */
export function partsOf(m: Message): Part[] {
  const out: Part[] = [];
  for (const b of blocksOf(m.content)) {
    if (b.type === "tool_result") {
      const text = typeof b.content === "string" ? b.content : blocksOf(b.content).map((x) => x.text ?? `[${x.type}]`).join("\n");
      out.push({ layer: RES, type: "tool_result", chars: contentChars(b.content), text, id: b.tool_use_id });
    } else if (b.type === "tool_use" || b.type === "server_tool_use") {
      const text = JSON.stringify(b.input ?? {});
      out.push({ layer: CLAUDE, type: "tool_use", chars: text.length + (b.name?.length ?? 0), name: b.name, text, id: b.id });
    } else if (b.type === "thinking") {
      const text = b.thinking ?? "";
      out.push({ layer: CLAUDE, type: "thinking", chars: text.length, text });
    } else if (b.type === "tool_addition" || b.type === "tool_removal") {
      const text = JSON.stringify(b);
      out.push({ layer: TOOLS, type: b.type, chars: text.length, text });
    } else if (b.type === "image" || b.type === "document") {
      out.push({ layer: m.role === "assistant" ? CLAUDE : YOU, type: b.type, chars: IMAGE_CHARS, text: `[${b.type}]` });
    } else if (typeof b.text === "string") {
      if (m.role === "assistant") out.push({ layer: CLAUDE, type: "text", chars: b.text.length, text: b.text });
      else if (m.role === "system") out.push({ layer: RULES, type: "reminder", chars: b.text.length, text: b.text });
      else if (isSummary(b.text)) out.push({ layer: CLAUDE, type: "summary", chars: b.text.length, text: b.text });
      else {
        // Claude Code folds its own notes into the person's message, marked with this tag.
        const notes = b.text.match(REMINDER);
        const rest = notes ? b.text.replace(REMINDER, "") : b.text;
        if (notes) out.push({ layer: RULES, type: "reminder", chars: b.text.length - rest.length, text: notes.join("\n") });
        if (rest.trim()) out.push({ layer: YOU, type: "text", chars: rest.length, text: rest });
      }
    } else {
      const text = JSON.stringify(b);
      out.push({ layer: m.role === "assistant" ? CLAUDE : RULES, type: b.type ?? "other", chars: text.length, text });
    }
  }
  return out;
}

function sizesOf(m: Message): Sizes {
  const s = none();
  for (const p of partsOf(m)) s[p.layer]! += p.chars;
  return s;
}

export const oneLine = (s: string, max = 160): string => {
  const t = s.slice(0, max * 4).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** The most telling field of a tool's input. */
export function toolLabel(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const o = input as Record<string, unknown>;
  for (const k of ["description", "file_path", "path", "command", "pattern", "query", "url", "skill", "prompt", "title", "text", "message"]) {
    if (typeof o[k] === "string" && o[k]) return oneLine(o[k]);
  }
  // Anything else is only telling when it is prose, not an id or an option.
  const first = Object.values(o).find((v): v is string => typeof v === "string" && /\S\s+\S/.test(v));
  return first ? oneLine(first) : "";
}

export function kindOf(r: Rec): string {
  const type = String(r.type ?? "untyped");
  if (type === "system" && r.subtype) return `system/${r.subtype}`;
  if (type === "attachment" && r.attachment?.type) return `attachment/${r.attachment.type}`;
  if (type === "assistant") return `assistant/${blocksOf(r.message?.content)[0]?.type ?? "empty"}`;
  if (type === "user") {
    if (r.isCompactSummary) return "user/summary";
    const first = blocksOf(r.message?.content)[0]?.type;
    return first === "tool_result" ? "user/tool_result" : r.promptSource ? "user/prompt" : "user/text";
  }
  return type;
}

/** Prompts a person or program sent, not the automatic messages Claude Code adds. */
export const isRealPrompt = (r: Rec): boolean =>
  Boolean(r.promptSource) && r.isMeta !== true && r.promptSource !== "system" && r.origin?.kind !== "task-notification";

/** What an attachment loaded, by name, when Claude Code recorded one. */
function loadsOf(a: Rec, rendered: number): [name: string, chars: number][] {
  const length = (v: unknown): number => (typeof v === "string" ? v.length : 0);
  switch (a.type) {
    case "instructions": return ((a.files ?? []) as Rec[]).map((f) => [String(f.path ?? "Instructions"), length(f.content)]);
    case "nested_memory": return [[String(a.path ?? "Nested instructions"), rendered]];
    case "mcp_instructions_delta": return ((a.addedNames ?? []) as unknown[]).map((name, i) => [String(name), length(a.addedBlocks?.[i])]);
    case "skill_listing": return [["Skill descriptions", rendered]];
    case "agent_listing_delta": return [["Agent descriptions", rendered]];
    case "deferred_tools_delta": return [["Names of tools to load on demand", rendered]];
    case "invoked_skills": return ((a.skills ?? []) as Rec[]).map((k) => [`Skill ${k.name}`, length(k.content)]);
    default: return [];
  }
}

const textOf = (content: unknown): string => blocksOf(content).filter((b) => b.type === "text" && b.text).map((b) => b.text!).join("\n");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

interface PendingRow { n: number; off: number; len: number; msg: Message | null; run: number; id: string | null; hashed: boolean }
/** The messages of a request: what it kept of the one before, and its own. -1 stands for one that is not in the transcript. */
export const nextList = (before: number[], keep: number, tail: number[]): number[] =>
  [...before.slice(0, keep), ...Array<number>(Math.max(0, keep - before.length)).fill(-1), ...tail];

interface Request { idx: number; base: string | null; keep: number; tail: number[]; shape: string; ts: number | null; missing: number }

/**
 * Reads one transcript, in as many pieces as it is written. It keeps what later lines refer
 * back to, so a growing file costs only its new bytes.
 */
export class TranscriptParser {
  offset = 0;
  lineCount = 0;
  sessionId: string | null = null;
  private batch: Batch = TranscriptParser.empty();
  private calls: CallRow[] = [];
  private callById = new Map<string, CallRow>();
  private toolById = new Map<string, ToolRow>();
  /** Results waiting for the next call, which shows what they cost to take in. */
  private unmeasured: ToolRow[] = [];
  private msgs: Sizes[] = [];
  private msgByHash = new Map<string, number>();
  private requests = new Map<string, Request>();
  private lists = new Map<string, number[]>();
  private shapes = new Map<string, { sys: number; tools: number }>();
  private pending: PendingRow[] = [];
  private run = 0;
  private uuids = new Set<string>();
  /** When the last call ended. Rows are not always written in time order. */
  private lastEnd = 0;
  /** Running sizes from the transcript itself, for versions that did not record requests. */
  private seen: Sizes = none();
  private compacted = false;
  private lastShape: string | null = null;

  constructor(readonly path: string) {}

  static empty(): Batch {
    return { lines: [], msgs: [], reqs: [], shapes: [], calls: new Set(), tools: new Set(), events: [], loads: [] };
  }

  /** The bytes just before `offset`. */
  private tail: Buffer = Buffer.alloc(0);
  private bytesBefore(fd: number): Buffer {
    const buf = Buffer.alloc(Math.min(256, this.offset));
    readSync(fd, buf, 0, buf.length, this.offset - buf.length);
    return buf;
  }

  /** Whether the file still holds what was read, so that reading on makes sense. */
  continues(): boolean {
    const fd = openSync(this.path, "r");
    try {
      return this.bytesBefore(fd).equals(this.tail);
    } finally {
      closeSync(fd);
    }
  }

  /** Read up to `size`, stopping at the last complete line. */
  read(size: number): Batch {
    this.batch = TranscriptParser.empty();
    const CHUNK = 16 << 20;
    const fd = openSync(this.path, "r");
    try {
      let carry: Buffer = Buffer.alloc(0);
      let at = this.offset;
      while (at < size) {
        const chunk = Buffer.allocUnsafe(Math.min(CHUNK, size - at));
        const got = readSync(fd, chunk, 0, chunk.length, at);
        if (got <= 0) break;
        at += got;
        const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, got)]) : chunk.subarray(0, got);
        let from = 0;
        for (let nl = buf.indexOf(10, from); nl >= 0; nl = buf.indexOf(10, from)) {
          this.line(buf.subarray(from, nl), fd);
          from = nl + 1;
        }
        carry = Buffer.from(buf.subarray(from));
      }
      this.tail = this.bytesBefore(fd);
    } finally {
      closeSync(fd);
    }
    return this.batch;
  }

  private line(bytes: Buffer, fd: number): void {
    const off = this.offset;
    const len = bytes.length;
    const n = this.lineCount++;
    this.offset += len + 1;
    if (!len) return;
    let r: Rec | null = null;
    try {
      r = JSON.parse(bytes.toString("utf8")) as Rec | null;
    } catch {
      // Listed as unreadable below.
    }
    if (!r || typeof r !== "object") {
      this.batch.lines.push({ n, off, len, kind: "unreadable", ts: null });
      return;
    }
    const parsed = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
    const ts = Number.isFinite(parsed) ? parsed : null;
    this.batch.lines.push({ n, off, len, kind: kindOf(r), ts });
    if (r.sessionId && !this.sessionId) this.sessionId = String(r.sessionId);
    // Some transcripts write rows a second time. The line is listed, but it happened once.
    if (typeof r.uuid === "string") {
      if (this.uuids.has(r.uuid)) return;
      this.uuids.add(r.uuid);
    }

    try {
      this.record(r, n, off, len, ts, fd);
    } catch {
      // The format is not documented and changes. A record in a new shape stays listed as a
      // line, and the rest of the transcript is read as usual.
    }
  }

  private record(r: Rec, n: number, off: number, len: number, ts: number | null, fd: number): void {
    switch (r.type) {
      case "api-request-blob": this.addMsg(String(r.hash), r.message as Message, [n], "blob"); break;
      case "api-request-shape": this.shape(r, n); break;
      case "api-request": this.request(r, n, ts, fd); break;
      case "assistant": this.assistant(r, n, off, len, ts); break;
      case "user": this.user(r, n, off, len, ts); break;
      case "attachment": {
        const text = Array.isArray(r.rendered) ? (r.rendered as Rec[]).reduce((s, x) => s + contentChars(x?.content), 0) : 0;
        this.seen[r.renderedRole === "user" ? YOU : RULES]! += text;
        for (const [name, chars] of loadsOf(r.attachment as Rec, text)) this.batch.loads.push({ line: n, kind: String(r.attachment.type), name, chars });
        break;
      }
      case "system": this.system(r, n, ts); break;
      case "pr-link":
        if (r.prRepository && typeof r.prNumber === "number") this.pr(r, n, ts);
        break;
    }
  }

  private lastPr = "";
  private pr(r: Rec, n: number, ts: number | null): void {
    const label = `${r.prRepository} ${r.prNumber}`;
    if (label === this.lastPr) return; // repeated on every save
    this.lastPr = label;
    this.event(n, "pr", ts, `Pull request ${r.prNumber}`);
  }

  private event(line: number, kind: DeepEvent["kind"], ts: number | null, label: string): void {
    this.batch.events.push({ line, kind, ts: ts ?? this.calls.at(-1)?.end ?? 0, seq: this.calls.length, label });
  }

  private addMsg(hash: string, m: Message, lines: number[], form: Form): number {
    const known = this.msgByHash.get(hash);
    if (known !== undefined) return known;
    const idx = this.msgs.length;
    const sizes = sizesOf(m);
    this.msgs.push(sizes);
    this.msgByHash.set(hash, idx);
    this.batch.msgs.push({ idx, role: m.role, sizes, lines, form });
    return idx;
  }

  private shape(r: Rec, n: number): void {
    const hash = String(r.shapeHash);
    if (this.shapes.has(hash)) return;
    const tools = (Array.isArray(r.shape?.tools) ? r.shape.tools : []) as Rec[];
    const detail = tools.map((t): [string, number] => [String(t.name ?? t.type ?? "tool"), JSON.stringify(t).length]);
    const row = { sys: contentChars(r.shape?.system), tools: detail.reduce((s, d) => s + d[1], 0) };
    this.shapes.set(hash, row);
    this.batch.shapes.push({ hash, ...row, line: n, detail });
  }

  private request(r: Rec, n: number, ts: number | null, fd: number): void {
    // Written twice, it is still one request.
    if (this.requests.has(String(r.id))) return;
    const hashes = (Array.isArray(r.tail) ? r.tail : []) as string[];
    // Only messages Claude Code did not write out itself have to be rebuilt from their rows.
    if (hashes.some((h) => !this.msgByHash.has(h))) this.hashPending(fd);
    const tail = hashes.map((h) => this.msgByHash.get(h) ?? -1);
    const base = typeof r.base === "string" ? r.base : null;
    const missing = tail.filter((t) => t < 0).length + (base && !this.requests.has(base) ? 1 : 0);
    const req: Request = { idx: this.requests.size, base, keep: num(r.keep), tail, shape: String(r.shapeHash), ts, missing };
    this.requests.set(String(r.id), req);
    this.batch.reqs.push({ idx: req.idx, line: n, base: base ? (this.requests.get(base)?.idx ?? null) : null, keep: req.keep, tail, shape: req.shape, missing });
  }

  /** Name every message built from the rows since the last request by its hash. */
  private hashPending(fd: number): void {
    const groups = new Map<string, { content: unknown[]; lines: number[]; fresh: boolean }>();
    let run = { id: -1, content: [] as unknown[], lines: [] as number[] };
    for (const p of this.pending) {
      const m = p.msg ?? this.reread(fd, p);
      if (!m) continue;
      if (p.id) {
        const g = groups.get(p.id) ?? { content: [], lines: [], fresh: false };
        g.content.push(...(Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]));
        g.lines.push(p.n);
        g.fresh ||= !p.hashed;
        p.hashed = true;
        groups.set(p.id, g);
        continue;
      }
      if (!p.hashed) this.addMsg(messageHash(m), m, [p.n], "rows");
      const content = Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }];
      if (run.id === p.run) {
        run = { id: p.run, content: [...run.content, ...content], lines: [...run.lines, p.n] };
      } else run = { id: p.run, content, lines: [p.n] };
      const joined = { role: "user", content: run.content };
      const fresh = !p.hashed;
      p.hashed = true;
      if (!fresh) continue;
      if (run.lines.length > 1 || typeof m.content === "string") this.addMsg(messageHash(joined), joined, run.lines, "rows");
    }
    for (const g of groups.values()) {
      if (!g.fresh) continue;
      const m = { role: "assistant", content: g.content };
      this.addMsg(messageHash(m), m, g.lines, "rows");
      const bare = g.content.filter((c) => (c as Block).type !== "thinking");
      if (bare.length < g.content.length) this.addMsg(messageHash({ role: "assistant", content: bare }), { role: "assistant", content: bare }, g.lines, "nothink");
    }
    // The newest rows may still be growing: a reply is written block by block.
    this.pending = this.pending.slice(-40);
  }

  private reread(fd: number, p: PendingRow): Message | null {
    const buf = Buffer.allocUnsafe(p.len);
    readSync(fd, buf, 0, p.len, p.off);
    try {
      return (JSON.parse(buf.toString("utf8")) as { message: Message }).message;
    } catch {
      return null;
    }
  }

  private wait(row: PendingRow): void {
    this.pending.push(row);
    const old = this.pending[this.pending.length - 1 - PENDING_IN_MEMORY];
    if (old) old.msg = null;
  }

  /** The full message list a request sent. */
  private listOf(id: string): number[] {
    const chain: Request[] = [];
    let list: number[] = [];
    for (let at: string | null = id; at; ) {
      const cached = this.lists.get(at);
      if (cached) {
        list = cached;
        break;
      }
      const q = this.requests.get(at);
      if (!q || chain.includes(q)) break;
      chain.push(q);
      at = q.base;
    }
    for (const q of chain.reverse()) list = nextList(list, q.keep, q.tail);
    this.lists.set(id, list);
    if (this.lists.size > 24) this.lists.delete(this.lists.keys().next().value!);
    return list;
  }

  private assistant(r: Rec, n: number, off: number, len: number, ts: number | null): void {
    const id = r.message?.id as string | undefined;
    if (!id) return;
    const at = ts ?? 0;
    if (r.message.model === SYNTHETIC_MODEL) {
      // Shown in place of a reply, and still sent back as part of the conversation.
      this.run++;
      this.wait({ n, off, len, msg: { role: "assistant", content: r.message.content }, run: this.run, id, hashed: false });
      const text = textOf(r.message.content);
      if (r.isApiErrorMessage && text) this.event(n, "error", ts, oneLine(text));
      return;
    }
    this.run++;
    this.wait({ n, off, len, msg: { role: "assistant", content: r.message.content }, run: this.run, id, hashed: false });

    let call = this.callById.get(id);
    if (!call) {
      call = this.startCall(r, id, n, at);
    } else {
      call.lastLine = n;
      call.end = Math.max(call.end, at);
      this.lastEnd = Math.max(this.lastEnd, at);
    }
    this.batch.calls.add(call);
    for (const b of blocksOf(r.message.content)) {
      if (b.type === "text" && b.text?.trim()) call.say ??= oneLine(b.text, 240);
      if (b.type === "tool_use" && b.id && !this.toolById.has(b.id)) {
        const tool: ToolRow = {
          id: b.id, name: b.name ?? "tool", label: toolLabel(b.input), seq: call.seq, line: n, resultLine: null,
          start: at, end: null, outChars: 0, error: false, tokens: null,
        };
        this.toolById.set(b.id, tool);
        this.batch.tools.add(tool);
      }
    }
    this.seen[CLAUDE]! += sizesOf({ role: "assistant", content: r.message.content })[CLAUDE]!;
  }

  private startCall(r: Rec, id: string, n: number, at: number): CallRow {
    const u = usageOf(r);
    const read = u.cacheRead;
    const context = u.contextTokens;
    const request = typeof r.requestRef === "string" ? this.requests.get(r.requestRef) : undefined;

    let sizes: Sizes;
    if (request) {
      sizes = none();
      for (const m of this.listOf(r.requestRef as string)) {
        const s = this.msgs[m];
        if (s) for (let i = 0; i < 6; i++) sizes[i]! += s[i]!;
      }
      const shape = this.shapes.get(request.shape);
      sizes[SYS]! += shape?.sys ?? 0;
      sizes[TOOLS]! += shape?.tools ?? 0;
    } else {
      // The system prompt and tools were not recorded: whatever the known text cannot
      // account for is theirs, and the interface says that it is a remainder.
      sizes = [...this.seen];
      const known = sizes.reduce((a, b) => a + b, 0);
      sizes[SYS] = Math.max(0, context * CHARS_PER_TOKEN - known);
    }

    const prev = this.calls.at(-1);
    const start = request?.ts ?? null;
    const call: CallRow = {
      seq: this.calls.length, messageId: id, line: n, lastLine: n, req: request?.idx ?? null,
      start, ts: at, end: at, model: u.model, effort: u.effort,
      input: u.inputTokens, read, w5: u.cacheCreation5m, w1h: u.cacheCreation1h, output: u.outputTokens, thinking: u.thinkingTokens,
      speed: u.speed, geo: u.inferenceGeo, web: u.webSearchRequests,
      sizes, cause: null, gap: prev ? Math.max(0, (start ?? at) - this.lastEnd) : 0, say: null,
    };
    if (prev) {
      const before = prev.input + prev.read + prev.w5 + prev.w1h;
      if (this.compacted) call.cause = "compact";
      else if (before > REBUILD_MIN && read < before / 2) {
        call.cause = prev.model !== call.model ? "model"
          : request && this.lastShape && this.lastShape !== request.shape ? "setup"
          : call.gap > 3_600_000 ? "hour" : call.gap > 300_000 ? "pause" : "other";
      }
    }
    this.compacted = false;
    if (request) this.lastShape = request.shape;
    const chars = sizes.reduce((a, b) => a + b, 0);
    for (const t of this.unmeasured) {
      t.tokens = chars ? Math.round((t.outChars / chars) * context) : null;
      this.batch.tools.add(t);
    }
    this.unmeasured = [];
    this.lastEnd = Math.max(this.lastEnd, at);
    this.calls.push(call);
    this.callById.set(id, call);
    return call;
  }

  private user(r: Rec, n: number, off: number, len: number, ts: number | null): void {
    const m = r.message as Message | undefined;
    if (!m) return;
    this.wait({ n, off, len, msg: { role: "user", content: m.content }, run: this.run, id: null, hashed: false });
    const s = sizesOf({ role: "user", content: m.content });
    for (let i = 0; i < 6; i++) this.seen[i]! += s[i]!;
    for (const b of blocksOf(m.content)) {
      const tool = b.type === "tool_result" && b.tool_use_id ? this.toolById.get(b.tool_use_id) : undefined;
      if (!tool || tool.resultLine !== null) continue;
      tool.resultLine = n;
      tool.end = ts;
      tool.outChars = contentChars(b.content);
      tool.error = b.is_error === true;
      this.unmeasured.push(tool);
      this.batch.tools.add(tool);
    }
    if (r.promptSource) {
      const text = textOf(m.content);
      if (text) this.event(n, isRealPrompt(r) ? "prompt" : "auto", ts, oneLine(unwrapPrompt(text) || text, 240));
    }
  }

  private system(r: Rec, n: number, ts: number | null): void {
    if (r.subtype === "compact_boundary") {
      const c = (r.compactMetadata ?? {}) as Rec;
      this.compacted = true;
      this.seen = none();
      this.event(n, "compact", ts, c.trigger === "manual" ? "Compacted on request" : "Compacted automatically");
    } else if (r.subtype === "api_error") {
      const e = (r.error ?? {}) as Rec;
      this.event(n, "retry", ts, oneLine(String(e.formatted ?? e.message ?? "The API returned an error")));
    }
  }
}
