import { homedir } from "node:os";
import { join } from "node:path";

const env = process.env;

export const claudeDir = (): string => env["CLAUDE_DIR"] ?? join(homedir(), ".claude");
export const projectsDir = (): string => join(claudeDir(), "projects");
export const liveSessionsDir = (): string => join(claudeDir(), "sessions");

/** Where the Claude desktop app keeps its own session list (Electron's per-user app data). */
export const desktopSessionsDir = (): string => {
  const appData =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : process.platform === "win32"
        ? (env["APPDATA"] ?? join(homedir(), "AppData", "Roaming"))
        : (env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"));
  return env["CLAUDE_DESKTOP_DIR"] ?? join(appData, "Claude", "claude-code-sessions");
};

/** Index DB lives outside ~/.claude — this tool never writes there. */
export const stateDir = (): string =>
  env["CSV_STATE_DIR"] ??
  join(env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state"), "claude-session-viewer");

export const dbPath = (): string => join(stateDir(), "index.db");

export const configPath = (): string =>
  env["CSV_CONFIG"] ??
  join(env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "claude-session-viewer", "config.json");
