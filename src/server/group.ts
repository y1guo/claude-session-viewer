import { sep } from "node:path";
import type { Config, GroupRule } from "./config.js";

/**
 * Path segments that carry no identity on their own — a group label made only of these
 * tells you nothing, so we keep looking further up the path.
 */
const GENERIC_SEGMENTS = new Set([
  "workdir", "work", "repo", "repos", "src", "checkout", "tree", "projects",
]);

/**
 * Opaque ids: uuids, hashes, and the generated names ephemeral workspaces use. Any
 * embedded run of 8+ hex characters counts, which catches `task-00309d4b6083` and
 * `yig-1965-cbcebe39c7f9` as well as bare uuids, while leaving real names like
 * `patient360` or `coding-agent-configs` alone (their longest hex run is short).
 */
const OPAQUE = /[0-9a-f]{8,}|^\d+$/i;

function isMeaningful(segment: string): boolean {
  const s = segment.toLowerCase();
  if (!s || s.startsWith(".")) return false;
  if (GENERIC_SEGMENTS.has(s)) return false;
  if (OPAQUE.test(s)) return false;
  return true;
}

function fillTemplate(template: string, groups: Record<string, string | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => groups[key] ?? whole);
}

/**
 * Zero-config grouping: the deepest path segment that actually names something.
 *
 * A single segment (rather than `parent/child`) is deliberate — it keeps the label stable
 * whether a session ran in a checkout at `~/GitHub/Org/repo` or in a throwaway workspace
 * at `.../<task-id>/workdir/repo`, so both land in the same group instead of splitting.
 * Users who want `Org/repo` precision add a rule in config (design §4.3).
 */
export function autoGroup(cwd: string): string {
  const segments = cwd.split(sep).filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i--) {
    const s = segments[i]!;
    if (isMeaningful(s)) return s;
  }
  return segments[segments.length - 1] ?? "unknown";
}

/** Configured rules win, in order; auto-derivation is the fallback. */
export function groupFor(cwd: string | null, cfg: Config): string {
  if (!cwd) return "unknown";
  for (const rule of cfg.groups) {
    const m = matchRule(cwd, rule);
    if (m) return m;
  }
  return autoGroup(cwd);
}

function matchRule(cwd: string, rule: GroupRule): string | null {
  let re: RegExp;
  try {
    re = new RegExp(rule.match);
  } catch {
    return null; // A bad user regex must not take the indexer down.
  }
  const m = re.exec(cwd);
  if (!m) return null;
  return fillTemplate(rule.label, m.groups ?? {});
}
