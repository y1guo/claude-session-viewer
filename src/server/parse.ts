import { openSync, readSync, closeSync, statSync } from "node:fs";
import { spawnRelay } from "./prompt.js";

export interface ParsedRequest {
  messageId: string;
  ts: number;
  model: string | null;
  inputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  /** `cacheCreation` split by TTL: 1-hour writes cost 2x input, 5-minute writes 1.25x. */
  cacheCreation5m: number;
  cacheCreation1h: number;
  outputTokens: number;
  thinkingTokens: number;
  /** input + cache_read + cache_creation — what the request occupied in the window. */
  contextTokens: number;
  stopReason: string | null;
  serviceTier: string | null;
  /** "fast" is billed at a premium on the models that support it. */
  speed: string | null;
  /** "us" (US-only inference) is billed at 1.1x. */
  inferenceGeo: string | null;
  webSearchRequests: number;
  /** Reasoning effort the request ran at; null when the model has no effort control. */
  effort: string | null;
}

/** An error Claude Code showed in place of a response (rate limit, auth, overload…). */
export interface ParsedApiError {
  messageId: string;
  ts: number;
  text: string;
}

export interface FileDelta {
  sessionId: string | null;
  cwd: string | null;
  gitBranch: string | null;
  ccVersion: string | null;
  entrypoint: string | null;
  requests: ParsedRequest[];
  apiErrors: ParsedApiError[];
  /**
   * The record ids of prompts a person or program sent, not of tool results or automatic
   * messages. Repeats are left in: a transcript can replay its own history.
   */
  turnIds: (string | null)[];
  firstTs: number | null;
  lastTs: number | null;
  /** Seconds of activity added by this chunk, given the caller's previous last timestamp. */
  activeSecondsDelta: number;
  aiTitle: string | null;
  /** A name the person gave the session. */
  customTitle: string | null;
  /** The first prompt a person or an SDK caller sent. */
  firstPrompt: string | null;
  /** The first prompt Claude Code injected itself, such as a coordinator's relay. */
  introPrompt: string | null;
  /** The local session whose command started this one, as recorded by Claude Code. */
  parentSessionId: string | null;
  /** The project coordinator that started this session. It runs in the cloud, so the id
   * does not name any transcript under ~/.claude. */
  coordinatorId: string | null;
  project: { id: string; name: string } | null;
  prLink: { repository: string; number: number } | null;
  /** Byte offset of the end of the last COMPLETE line consumed. */
  bytesParsed: number;
}

interface UsageBlock {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number };
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  server_tool_use?: { web_search_requests?: number };
  service_tier?: string;
  speed?: string;
  inference_geo?: string;
}

interface Record_ {
  type?: string;
  uuid?: string;
  timestamp?: string;
  sessionId?: string;
  cwd?: string;
  gitBranch?: string;
  version?: string;
  entrypoint?: string;
  promptSource?: string;
  origin?: { kind?: string } | null;
  isMeta?: boolean;
  aiTitle?: string;
  customTitle?: string;
  /** On `derived-from` records: the sessions this one came from, and how. */
  sessions?: { type?: string; id?: string | null; via?: string }[];
  attachment?: { type?: string; systemPrompt?: unknown };
  prNumber?: number;
  prRepository?: string;
  requestId?: string;
  isApiErrorMessage?: boolean;
  effort?: string;
  /** A one-turn effort override; null when the turn ran at the session's `effort`. */
  perTurnEffort?: string | null;
  message?: {
    id?: string;
    model?: string;
    usage?: UsageBlock;
    stop_reason?: string;
    content?: unknown;
  };
}

export const SYNTHETIC_MODEL = "<synthetic>";

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** What an `assistant` record says about its call: everything that is priced, and the effort. */
export function usageOf(rec: any): Omit<ParsedRequest, "messageId" | "ts" | "stopReason" | "serviceTier"> {
  const u = rec.message?.usage ?? {};
  const inputTokens = num(u.input_tokens);
  const cacheRead = num(u.cache_read_input_tokens);
  const cacheCreation = num(u.cache_creation_input_tokens);
  // Without a TTL breakdown every write is the API's default 5-minute TTL.
  const cacheCreation1h = num(u.cache_creation?.ephemeral_1h_input_tokens);
  return {
    model: str(rec.message?.model),
    inputTokens,
    cacheRead,
    cacheCreation,
    cacheCreation5m: Math.max(0, cacheCreation - cacheCreation1h),
    cacheCreation1h,
    outputTokens: num(u.output_tokens),
    thinkingTokens: num(u.output_tokens_details?.thinking_tokens),
    contextTokens: inputTokens + cacheRead + cacheCreation,
    speed: str(u.speed),
    inferenceGeo: str(u.inference_geo),
    webSearchRequests: num(u.server_tool_use?.web_search_requests),
    effort: str(rec.perTurnEffort) ?? str(rec.effort),
  };
}

export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Prompts a person or program sent, not the automatic messages Claude Code adds. */
export const isRealPrompt = (r: Pick<Record_, "promptSource" | "isMeta" | "origin">): boolean =>
  // Background-task reports are automatic even when they arrive as "sdk".
  Boolean(r.promptSource) && r.isMeta !== true && r.promptSource !== "system" && r.origin?.kind !== "task-notification";

/** The text of a message's `content`, which is a string or a block array. */
function textOf(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = (content as ({ type?: string; text?: string } | null)[])
    .filter((b) => b?.type === "text" && typeof b.text === "string" && b.text.trim())
    .map((b) => b!.text!);
  return parts.length ? parts.join("\n") : null;
}

/** The project a thread belongs to, which Claude Code states only in the system prompt. */
function projectOf(systemPrompt: unknown): { id: string; name: string } | null {
  const parts: unknown[] = Array.isArray(systemPrompt) ? systemPrompt : [systemPrompt];
  const text = parts.map((p) => (typeof p === "string" ? p : ((p as { text?: string } | null)?.text ?? ""))).join("\n");
  const m = /^Project: "(.+?)" \(id: `(chan_\w+)`\)/m.exec(text);
  return m?.[1] && m[2] ? { name: m[1], id: m[2] } : null;
}

/**
 * Parse the portion of a JSONL transcript starting at `fromOffset`.
 *
 * Transcripts are append-only, so a partially written trailing line is normal: we stop at
 * the last newline and report that offset, and the next pass picks the line up whole.
 */
export function parseFile(path: string, fromOffset: number, priorLastTs: number | null, activeGapSeconds: number): FileDelta {
  const delta: FileDelta = {
    sessionId: null,
    cwd: null,
    gitBranch: null,
    ccVersion: null,
    entrypoint: null,
    requests: [],
    apiErrors: [],
    turnIds: [],
    firstTs: null,
    lastTs: null,
    activeSecondsDelta: 0,
    aiTitle: null,
    customTitle: null,
    firstPrompt: null,
    introPrompt: null,
    parentSessionId: null,
    coordinatorId: null,
    project: null,
    prLink: null,
    bytesParsed: fromOffset,
  };

  const size = statSync(path).size;
  if (size <= fromOffset) return delta;

  const length = size - fromOffset;
  const buf = Buffer.allocUnsafe(length);
  const fd = openSync(path, "r");
  try {
    let read = 0;
    while (read < length) {
      const n = readSync(fd, buf, read, length - read, fromOffset + read);
      if (n <= 0) break;
      read += n;
    }
    if (read < length) buf.subarray(read).fill(0);
  } finally {
    closeSync(fd);
  }

  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline < 0) return delta; // no complete line yet
  const text = buf.subarray(0, lastNewline).toString("utf8");
  delta.bytesParsed = fromOffset + lastNewline + 1;

  const seenMessageIds = new Set<string>();
  const times: number[] = [];

  for (const line of text.split("\n")) {
    if (!line) continue;
    let rec: Record_;
    try {
      rec = JSON.parse(line) as Record_;
    } catch {
      continue; // a corrupt line must not abort the file
    }

    if (rec.sessionId && !delta.sessionId) delta.sessionId = rec.sessionId;
    if (rec.cwd) delta.cwd = rec.cwd;
    if (rec.gitBranch) delta.gitBranch = rec.gitBranch;
    if (rec.version) delta.ccVersion = rec.version;
    if (rec.entrypoint) delta.entrypoint = rec.entrypoint;

    let ts: number | null = null;
    if (rec.timestamp) {
      const parsed = Date.parse(rec.timestamp);
      if (Number.isFinite(parsed)) {
        ts = parsed;
        if (delta.firstTs === null || ts < delta.firstTs) delta.firstTs = ts;
        if (delta.lastTs === null || ts > delta.lastTs) delta.lastTs = ts;
        times.push(ts);
      }
    }

    switch (rec.type) {
      case "assistant": {
        const id = rec.message?.id;
        // One API response is written once per content block, each repeating the full
        // usage object. Dedupe on message.id or every token number roughly doubles.
        if (!id || seenMessageIds.has(id)) break;
        seenMessageIds.add(id);
        // Claude Code writes `<synthetic>` records itself, with zero usage: not calls (design
        // §5). API errors are kept for the context plot; placeholders are dropped.
        if (rec.message?.model === SYNTHETIC_MODEL) {
          const text = textOf(rec.message.content);
          if (rec.isApiErrorMessage && text) delta.apiErrors.push({ messageId: id, ts: ts ?? 0, text: text.slice(0, 300) });
          break;
        }
        delta.requests.push({
          messageId: id,
          ts: ts ?? 0,
          ...usageOf(rec),
          stopReason: rec.message?.stop_reason ?? null,
          serviceTier: rec.message?.usage?.service_tier ?? null,
        });
        break;
      }
      case "user": {
        // Records without promptSource are tool results, not turns. SDK sessions use
        // "sdk"; filtering to "typed" would report 0 turns for all of them.
        if (rec.promptSource) {
          const injected = !isRealPrompt(rec);
          if (!injected) delta.turnIds.push(rec.uuid ?? null);
          if (injected ? delta.introPrompt === null : delta.firstPrompt === null) {
            const t = textOf(rec.message?.content);
            if (t && injected) {
              delta.introPrompt = t;
              // Only a prompt Claude Code injected counts: anyone can paste a relay tag.
              delta.coordinatorId = spawnRelay(t);
            } else if (t) delta.firstPrompt = t;
          }
        }
        break;
      }
      case "ai-title": {
        if (rec.aiTitle) delta.aiTitle = rec.aiTitle;
        break;
      }
      case "custom-title": {
        if (rec.customTitle) delta.customTitle = rec.customTitle;
        break;
      }
      case "derived-from": {
        // Compactions and resumes list the session itself; only a subprocess has a parent.
        const parent = Array.isArray(rec.sessions) ? rec.sessions.find((s) => s?.via === "subprocess" && s.id && s.id !== rec.sessionId) : undefined;
        // The first one started it; a later one resumed it.
        if (parent?.id) delta.parentSessionId ??= parent.id;
        break;
      }
      case "attachment": {
        if (!delta.project && rec.attachment?.type === "prompt_snapshot") delta.project = projectOf(rec.attachment.systemPrompt);
        break;
      }
      case "pr-link": {
        if (rec.prRepository && typeof rec.prNumber === "number") {
          delta.prLink = { repository: rec.prRepository, number: rec.prNumber };
        }
        break;
      }
    }
  }

  // Records are not written in time order, and time already counted must not count again.
  let prevTs = priorLastTs;
  for (const ts of times.sort((a, b) => a - b)) {
    const gap = prevTs === null ? 0 : (ts - prevTs) / 1000;
    if (gap < 0) continue;
    if (gap <= activeGapSeconds) delta.activeSecondsDelta += gap;
    prevTs = ts;
  }

  return delta;
}
