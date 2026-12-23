import type { Figure } from "./data.js";

/** What the words mean, once for the tooltips, the "Source" panels and the guide. */
interface Term extends Figure { tip: string }
const term = (tag: Figure["tag"], name: string, tip: string, how: string): Term => ({ tag, name, tip, how });

export const TERMS = {
  cost: term("Calculated", "Cost", "Every token at the API list price, agents included. Below it, what the session itself cost without them. A subscription is not billed this way.", "Every token at the API list price, agents included. Below it is what the session itself cost, without its agents; what each agent cost is in the list of transcripts inside the session. A subscription is not billed this way."),
  rebuilt: term("Interpretation", "Rebuilding", "Paid again for text that the cache had held and lost, mostly because a session went on after a pause.", "What was paid again for text that the cache had held and lost, mostly because a session went on after a pause. Agents are included."),
  cached: term("Calculated", "From cache", "The part of all tokens sent that was read from the cache, at a tenth of the full price or less.", "The tokens read from the cache, of all tokens sent, agents included."),
  compactions: term("Recorded", "Compactions", "How often a summary replaced the conversation to make room. Below it, the largest context of any call.", "How many times a summary replaced the conversation because the context was full, or on request. Each one is paid for: the summary is written, and what was lost is often read again. Below it is the largest context of any call. Auto-compaction keeps that near one limit in long sessions, so one far above the others went without it. Agents are not included in either."),
  active: term("Calculated", "Active time", "Time in which the session itself was writing, without the pauses. Agents are not included. Below it, the time from the first message to the last.", "The gaps between messages, leaving out every gap longer than the configured limit, which is five minutes unless you changed it. Agents are not included, so a long wait for one counts as a pause. Below it is the time from the first message to the last, pauses included."),
  heights: term("Recorded", "Heights", "", "The tokens sent in each call, all on one scale. A row of normal height is full where your sessions are usually compacted, taken from the latest automatic compactions; with fewer than three of them, from the auto-compact window in Claude’s settings; without that, from the largest context there is. A session that went further gets a taller row, with a dashed line at the normal height."),
} satisfies Record<string, Term>;

/** The figures of a single call and of a replay. */
export const CALL = {
  call: ["Call", "One request to Claude and its reply. Claude remembers nothing in between, so each call sends the whole conversation again."],
  peak: ["Peak context", "The most that was sent to Claude in one call."],
  reused: ["Reused", "Tokens read from the cache, at a tenth of the price of new ones or less, depending on the model."],
  fresh: ["New", "Tokens sent for the first time, or again because the cache no longer had them."],
  written: ["Written", "Tokens Claude wrote: its reply, its thinking and its tool calls."],
  took: ["Claude took", "From sending the request to the end of the reply."],
  tools: ["Tools took", "From the start of the first tool of this call to the end of the last one."],
} satisfies Record<string, [name: string, tip: string]>;

export const TAGS: [Figure["tag"], string][] = [
  ["Recorded", "Read from Claude Code’s own files as it is."],
  ["Calculated", "Worked out from recorded numbers, with nothing assumed."],
  ["Estimated", "The exact total is recorded, but its parts are divided by length."],
  ["Interpretation", "The viewer’s own reading of the numbers. It can be wrong, and you can switch it off."],
];

export const INTERPRETATIONS = "Some of what you read here is the viewer’s own reading of the numbers: headlines that name what stands out, why a cache was lost, and what looks wasteful. With this off, only what was recorded, calculated or estimated is left.";
