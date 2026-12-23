import { closeSync, openSync, readSync } from "node:fs";

/** One matching line: where it starts and the text around the match. */
export interface Match { off: number; before: string; match: string; after: string }

const CHUNK = 8 << 20;
const AROUND = 90;

/**
 * Find lines containing `query` by scanning the file itself. Transcripts are JSON, so the
 * query is escaped the way it would be written there. Letters match in either case (ASCII only).
 */
export function* scanFile(path: string, size: number, query: string): Generator<Match> {
  const escaped = JSON.stringify(query).slice(1, -1);
  // One character per byte makes the scan fast; the query needs the same treatment.
  const needle = new RegExp(Buffer.from(escaped, "utf8").toString("latin1").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  const fd = openSync(path, "r");
  try {
    let at = 0;
    let carry: Buffer = Buffer.alloc(0);
    while (at < size) {
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, size - at));
      const got = readSync(fd, chunk, 0, chunk.length, at);
      if (got <= 0) break;
      const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, got)]) : chunk.subarray(0, got);
      const base = at - carry.length;
      at += got;
      const end = buf.lastIndexOf(10) + 1;
      carry = Buffer.from(buf.subarray(end));
      if (!end) continue;
      const text = buf.toString("latin1", 0, end);
      needle.lastIndex = 0;
      for (let m = needle.exec(text); m; m = needle.exec(text)) {
        const start = text.lastIndexOf("\n", m.index) + 1;
        const stop = text.indexOf("\n", m.index);
        const utf8 = (a: number, b: number): string => Buffer.from(text.slice(Math.max(start, a), Math.min(stop, b)), "latin1").toString("utf8").replace(/^\ufffd+|\ufffd+$/g, "");
        yield { off: base + start, before: utf8(m.index - AROUND, m.index), match: utf8(m.index, m.index + m[0].length), after: utf8(m.index + m[0].length, m.index + m[0].length + AROUND) };
        needle.lastIndex = stop + 1; // one match per line
      }
    }
  } finally {
    closeSync(fd);
  }
}
