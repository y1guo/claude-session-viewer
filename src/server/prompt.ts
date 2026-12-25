/**
 * Recover what a person actually wrote from the text Claude Code recorded as a prompt.
 *
 * Harnesses wrap prompts in machine envelopes: a relay note from a coordinating session, a
 * chat message inside `<wake>` metadata, a slash command split over tags, reminders. Shown
 * raw, a session's name becomes `<relay from="coordinator" session="…`.
 */

/** Elements that are only ever machine context, dropped together with their content. */
const MACHINE_ELEMENTS = ["system-reminder", "system-note", "local-command-caveat", "local-command-stdout", "task-id", "tool-use-id"];

function element(text: string, name: string): string | null {
  return new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() || null;
}

/** Envelopes escape the text they carry; `&amp;` last, so `&amp;lt;` decodes once. */
function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Messages in an envelope, by opening-tag attributes; the one that woke the session wins. */
function personMessage(text: string): string | null {
  const messages = [...text.matchAll(/<message\s([^>]*)>([\s\S]*?)<\/message>/g)].filter((m) => /from="human"/.test(m[1]!));
  const chosen = messages.find((m) => /trigger="true"/.test(m[1]!)) ?? messages[0];
  return chosen?.[2]?.trim() || null;
}

/** The coordinator whose relay started this session, or null. */
export function spawnRelay(text: string): string | null {
  const tag = /^\s*<relay\s([^>]*)>/.exec(text)?.[1];
  if (!tag || !/reason="spawn"/.test(tag)) return null;
  return /session="([\w-]+)"/.exec(tag)?.[1] ?? null;
}

/** Far above any real prompt. Titles are worked out per row on each request, so this is bounded. */
const MAX_PROMPT = 20_000;

/** Strip every envelope we recognise. Returns "" when nothing a person wrote is left. */
export function unwrapPrompt(raw: string): string {
  let text = raw.slice(0, MAX_PROMPT);

  const said = personMessage(text);
  if (said) {
    text = decodeEntities(said).replace(/<attachment\b[^>]*\/?>(?:<\/attachment>)?/g, "");
  } else if (/^\s*<relay\s/.test(text)) {
    const cited = [...text.matchAll(/<cited\s([^>]*)>([\s\S]*?)<\/cited>/g)].filter((m) => /author="user"/.test(m[1]!));
    const note = element(text, "note") ?? "";
    // A note that opens "Task: …" says what the session is for; the message cited with it may
    // be any part of a longer conversation.
    const task = /^Task:\s*(\S[\s\S]*)$/.exec(note)?.[1];
    text = decodeEntities(task ? task[0]!.toUpperCase() + task.slice(1) : (cited.at(-1)?.[2] ?? note));
  } else if (/^\s*<command-(?:name|message|args)>/.test(text)) {
    text = `${element(text, "command-name") ?? ""} ${element(text, "command-args") ?? ""}`;
  } else if (/^\s*<task-notification>/.test(text)) {
    text = element(text, "summary") ?? "";
  }

  for (const name of MACHINE_ELEMENTS) {
    text = text.replace(new RegExp(`<${name}(?:\\s[^>]*)?>[\\s\\S]*?</${name}>`, "g"), "");
  }
  text = text.replace(/<!--[\s\S]*?-->/g, "").trim();
  // An unknown wrapper around the whole prompt. Tags inside prose stay: "fix the <button>".
  for (let m; (m = /^<([a-z][\w-]*)(?:\s[^<>]*)?>\s*/.exec(text)); ) {
    const close = `</${m[1]}>`;
    text = text.slice(m[0].length).trim();
    if (text.endsWith(close)) text = text.slice(0, -close.length).trimEnd();
  }
  return text;
}

/** `Autopilot run ID: 01a265d5-…`: a label and an opaque id, which names nothing readable. */
const OPAQUE_LINE = /^(?:[^:]{0,60}:\s*)?[0-9a-f]{8}[0-9a-f-]{8,}[.\s]*$/i;
/** `Task title: Nightly check` — a prompt template naming its own subject. */
const TITLE_LINE = /^(?:[\w-]+ )?title:\s*(\S.{2,})$/i;

/** Drop the Markdown that opens a line; it means nothing in a one-line name. */
function plain(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^(?:[-*+]|\d{1,2}[.)])\s+/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .trim();
}

/** A line with its opaque ids masked: a template that differs only in them is the same line. */
export const maskIds = (line: string): string => line.replace(/\b[0-9a-f]{8,}(?:-[0-9a-f]+)*\b/gi, (id) => (/\d/.test(id) ? "#" : id));

/** The line of an unwrapped prompt that best names the session. `boilerplate` holds masked lines. */
export function headline(text: string, boilerplate: Set<string>): string | null {
  const lines = text.split("\n").map((l) => l.trim());
  const labelled = lines.slice(0, 15).find((l) => TITLE_LINE.test(l));
  if (labelled) return plain(TITLE_LINE.exec(labelled)![1]!);
  const content = lines.filter((l) => /[\p{L}\p{N}]/u.test(l) && !l.startsWith("```") && !/^@"[^"]*"$/.test(l));
  const own = content.filter((l) => !boilerplate.has(maskIds(l)));
  // When only the ids tell this prompt from others, a line with one is still its best name.
  const useful = own.length ? own : content.filter((l) => maskIds(l) !== l);
  // Quoted lines and bare ids only when the prompt has nothing better.
  const pick = useful.find((l) => !l.startsWith(">") && !OPAQUE_LINE.test(l)) ?? useful[0];
  return pick ? plain(pick.replace(/^>\s*/, "")) || null : null;
}

/** Cut long text after its first full sentence, or a clause of it, when that gives a usable name. */
export function firstSentence(s: string): string {
  const min = 12;
  const max = 110;
  if (s.length <= 80) return s;
  for (const m of s.matchAll(/[.?!](?=\s)|[。？！]/g)) {
    const end = m.index + 1;
    if (end > max) break;
    if (end >= min) return s.slice(0, end).replace(/[.。]$/, "");
  }
  // One long sentence: stop at the last clause that fits, rather than mid-word at the limit.
  if (s.length <= max) return s;
  const clause = [...s.slice(0, 90).matchAll(/[,;:](?=\s)|\s(?=\()|[，；：]/g)].at(-1);
  const cut = clause ? s.slice(0, clause.index).replace(/\s\([^)]*$/, "") : "";
  return cut.length >= min ? cut : s;
}
