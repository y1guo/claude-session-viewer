import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./db.js";
import { desktopSessionsDir } from "./paths.js";

/**
 * Titles from the Claude desktop app, for sessions that `claude agents --json` never named
 * (names.ts): it lists only open ones, and nothing official gives the title of a closed one.
 *
 * Project threads have no title record in their transcript at all. The names are in one small JSON file per
 * session, in the app's own folder. Only the session id and the title are taken from it,
 * and the folder is only ever read. Without the app there is no folder and no titles.
 */

interface DesktopTitle {
  sessionId: string;
  title: string;
}

/** The app rewrites these files often, so an unchanged one is not parsed again. */
const cache = new Map<string, { mtime: number; entry: DesktopTitle | null }>();

let warned = false;

function readTitle(path: string): DesktopTitle | null {
  const mtime = statSync(path).mtimeMs;
  const cached = cache.get(path);
  if (cached?.mtime === mtime) return cached.entry;
  const { cliSessionId, title } = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const entry =
    typeof cliSessionId === "string" && typeof title === "string" && title.trim() ? { sessionId: cliSessionId, title: title.trim() } : null;
  cache.set(path, { mtime, entry });
  return entry;
}

/** Copy the app's current titles onto indexed sessions. Returns how many changed. */
export function syncDesktopTitles(db: DB, dir: string = desktopSessionsDir()): number {
  let files: string[];
  try {
    files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /(?:^|[\\/])local_[^\\/]+\.json$/.test(f));
  } catch (err) {
    // No folder: the desktop app is not installed. Anything else would leave sessions with
    // worse names for no visible reason, so say it, once.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && !warned) {
      warned = true;
      console.warn("desktop titles: cannot read the app's session folder:", err);
    }
    return 0;
  }
  const titles = new Map<string, string>();
  for (const file of files) {
    try {
      const entry = readTitle(join(dir, file));
      if (entry) titles.set(entry.sessionId, entry.title);
    } catch {
      // Half-written or just deleted: the title we already have stays.
    }
  }
  // A changed title is a rename, so it replaces a saved name too. If the session is open, the
  // command soon gives the new one.
  const update = db.prepare(
    `UPDATE session SET claude_name = CASE WHEN desktop_title IS NULL THEN claude_name END, desktop_title = ?
     WHERE session_id = ? AND desktop_title IS NOT ?`,
  );
  let changed = 0;
  db.transaction(() => {
    for (const [sessionId, title] of titles) changed += update.run(title, sessionId, title).changes;
  })();
  return changed;
}
