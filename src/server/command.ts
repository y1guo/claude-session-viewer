import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export type CommandResult = { stdout: string } | { error: string };

interface Options {
  timeoutMs: number;
  /** Added to this process's own environment. */
  env?: Record<string, string>;
  maxBuffer?: number;
}

const expandHome = (value: string): string => (value.startsWith("~/") ? join(homedir(), value.slice(2)) : value);

/** Run a command the user configured, as argv with no shell. A leading `~/` is the home folder. Never rejects. */
export function runCommand(argv: string[], { timeoutMs, env = {}, maxBuffer = 4 << 20 }: Options): Promise<CommandResult> {
  return new Promise((resolve) => {
    const [command, ...args] = argv.map(expandHome);
    const added = Object.fromEntries(Object.entries(env).map(([name, value]) => [name, expandHome(value)]));
    if (!command) return resolve({ error: "no command" });
    execFile(command, args, { timeout: timeoutMs, maxBuffer, env: { ...process.env, ...added } }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout });
      const said = stderr.trim().split("\n")[0];
      resolve({ error: said || (err.killed ? `stopped after ${timeoutMs} ms` : err.message) });
    });
  });
}

/** The string at a dotted path such as "issue.title", or null. */
export function pluck(value: unknown, path: string): string | null {
  let current: unknown = value;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object") return null;
    current = (current as Record<string, unknown>)[segment];
  }
  return typeof current === "string" && current.trim() ? current.trim() : null;
}
