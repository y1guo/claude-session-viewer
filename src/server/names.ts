import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import type { DB } from "./db.js";

/**
 * Session names from Claude Code's own command, `claude agents --json`: the supported way to
 * read them. It lists sessions only while they are open, so each name is saved. Without the
 * command, or with one too old for it, there are no names and nothing else changes.
 */

const TIMEOUT_MS = 5_000;

/**
 * Whether a name only stands in for a title: `my-app-3f` after the folder, or a host name and
 * random words, such as `mac-quiet-otter`. A person's own hyphenated name is in the transcript.
 */
export function isPlaceholder(name: string, cwd: string): boolean {
  const folder = basename(cwd);
  return /^[\w.]+(-[\w.]+)+$/.test(name) || (name.startsWith(`${folder}-`) && name.length === folder.length + 3);
}

/** The command's output, or null. A service's PATH often lacks the folder Claude Code installs to. */
function listOpenSessions(): Promise<string | null> {
  const env = {
    ...process.env,
    PATH: [process.env["PATH"], join(homedir(), ".local", "bin")].filter(Boolean).join(delimiter),
    // Listing needs no network, and this app must cause no traffic.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  // SIGKILL, so that a hung command cannot outlive the timeout and pile up with every sweep.
  return new Promise((resolve) => {
    execFile("claude", ["agents", "--json"], { env, timeout: TIMEOUT_MS, killSignal: "SIGKILL" }, (err, stdout) => resolve(err ? null : stdout));
  });
}

/** Save the names of the open sessions. Returns how many changed. */
export async function syncClaudeNames(db: DB, list: () => Promise<string | null> = listOpenSessions): Promise<number> {
  let sessions: unknown;
  try {
    sessions = JSON.parse((await list()) ?? "[]");
  } catch {
    return 0;
  }
  if (!Array.isArray(sessions)) return 0;
  const update = db.prepare("UPDATE session SET claude_name = ? WHERE session_id = ? AND claude_name IS NOT ?");
  let changed = 0;
  for (const session of sessions as (Record<string, unknown> | null)[]) {
    const { sessionId, name, cwd } = session ?? {};
    if (typeof sessionId !== "string" || typeof name !== "string" || !name.trim()) continue;
    if (isPlaceholder(name.trim(), typeof cwd === "string" ? cwd : "")) continue;
    changed += update.run(name.trim(), sessionId, name.trim()).changes;
  }
  return changed;
}
