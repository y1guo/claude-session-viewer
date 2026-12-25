# Handoff — claude-session-viewer

What the next agent should know before changing anything: decisions that are settled, facts
about the data that were measured, and traps that already bit. `design.md` is the design.

## Current phase: the plan is built

One server and two interfaces. The classic one at `/` (`src/web`: Sessions, Map, Timeline,
Insights) answers from `index.db`. The newer one at `/next` (`src/next`) adds an index of its own,
`deep.db`, and is where new work goes (`design.md` §13). `/` stays until Yi decides otherwise.

`src/next` imports several modules of `src/web` (`api.ts`, `format.ts`, `tree.ts`, `ui.tsx`,
`url.ts`, `versions.ts`), so a change there reaches both.

**Before changing the indexer or any metric, read `design.md` §5 and §4.1.** Do not invent
metric definitions of your own: this class of tool lies to you if the definitions drift.

## What is decided

- **Stack**: TypeScript end to end. Node + Hono, SQLite (`better-sqlite3`), Vite + React,
  hand-rolled lists and SVG charts, polling instead of a file watcher (`design.md` §3).
- **`multica` sessions are first-class.** Yi uses Multica as a proxy for using Claude Code,
  so they are real usage: not hidden, not excluded. See "The multica problem" below.
- **Retention mirrors the filesystem.** Index rows go when their JSONL does.
- **Cost** is an estimate at list prices, and the pages say so.
- **Dropped**: a separate `/live` page, a typed search language, and a text index
  (`design.md` §6.2, §10).
- **Non-goals**: any write or delete action, several machines, auth (`design.md` §6.5).
- **This ships to other people**, which makes portability a standing constraint:

## ⚠️ Portability is a hard constraint

Yi's words: *"some other users who use my software might not have multica so we should
not require it."* Consequences, all of which are easy to violate by accident:

- **No hardcoded paths.** `/Users/yiguo/...` must not appear anywhere in shipped code or
  shipped defaults. Yi's own rules belong in `config.example.json`, which is an example.
- **No multica branching in core.** The indexer must not contain the string `multica` in
  a conditional. Everything workflow-specific is expressed as config: boilerplate
  patterns, extraction regexes, group rules, enrichers.
- **Zero-config must be usable.** Someone who installs this and runs it with no config
  file gets sensible group labels (derived from the path, see `design.md` §4.3) and a sensible title for every session (every ladder rung but 4 in
  §5 need no config).
- **Optional tools stay optional.** A missing binary, a timeout, or a non-zero exit is a
  skipped enrichment, never an error, never a blocked index, never a failed page load.
- **No shell.** Enricher commands are spawned as argv. Transcript text is never
  interpolated into a shell string.

The multica findings below are still worth reading — they are the concrete case the
generic machinery has to handle. Just don't encode them as branches.

## The multica problem (read before touching titles or turn counting)

Making multica sessions first-class is harder than it sounds, because every convenient
identifier is missing. Measured, not guessed:

- **No `ai-title`** — 0 of 300 sampled multica sessions have one.
- **Identical first prompt** — every single one opens with "You are running as a local
  coding agent for a Multica workspace." Naive "first prompt as title" labels 6,000 rows
  identically.
- **`gitBranch` is `HEAD`** (detached) — useless as a label.
- **`promptSource` is `"sdk"`, not `"typed"`.** Across 200 recent sessions: 5,991 user
  records with no `promptSource` (tool results), 399 `sdk`, 12 `typed`. **Counting only
  `typed` reports 0 turns for every multica session.** Automatic messages can also carry
  `sdk`; `design.md` §5 says which records are not turns.
- `cwd` shape is `…/<workspaceId>/<taskId>/workdir`; `<taskId>` is bare hex, `task-<hex>`,
  or `yig-<num>-<hex>`. **One session per task dir** (299/300), so task ↔ session is 1:1.
- Recoverable identity: `Your assigned issue ID is: <uuid>` in the bootstrap prompt
  (46/200 sessions), and `pr-link` records giving `{prRepository}#{prNumber}` (7/300).
- The `multica` CLI resolves that UUID to an issue title through an optional enricher
  (`design.md` §4.4). It is never a dependency: without it the ladder goes on to the next rung.

The title ladder that falls out of this is pinned in `design.md` §5.

## Findings you can trust without re-checking

All measured against this machine's `~/.claude` on 2026-09-01. Full detail in
`design.md` §1; the load-bearing parts:

- **Corpus**: 1.38 GB, 6,106 `*.jsonl`, 447,411 lines, 1,909 project dirs (1,891 of them
  `multica` SDK workdirs), 406 sessions with subagents, data from ~2026-07-13.
- **Full cold parse in Node is 4.8 s** (streaming, `JSON.parse` per line). Benchmarked,
  not estimated. This is why the design has no worker pool and no non-JS runtime.
  Do not re-architect around a performance problem that does not exist.
- **Assistant records are duplicated per content block**, each carrying the *same* full
  `usage` object. 218,284 assistant lines → **111,384** real API calls. **Dedupe on
  `message.id` before any arithmetic**, or every token number is ~2× too high.
- **Subagent transcripts are not in the parent file.** They are at
  `<sessionId>/subagents/agent-<id>.jsonl` with a sibling `.meta.json` carrying
  `agentType`, `description`, `toolUseId`, `spawnDepth`, and `parentAgentId` for depth-2.
  Parent-session totals therefore undercount; own-vs-rollup must be labeled separately.
- **Liveness is a real signal, not a heuristic**: `~/.claude/sessions/<pid>.json` carries
  `status: "busy" | "idle"`, a derived name, cwd, entrypoint, and CC version. Validate
  with `kill(pid, 0)` **and** match the file's `procStart` against the OS process start
  time, or a recycled PID will show a dead session as live. `sdk-cli` entries omit
  `status`.
- **The `<cwd-slug>` directory name is lossy** (a literal `-` in a path is
  indistinguishable from a `/` separator). Never reverse it — read `cwd` off any record
  inside the file.
- **Transcripts are append-only**, which is what makes incremental indexing trivial:
  store `bytes_parsed` per file and seek to it. No file was observed containing more
  than one `sessionId`.

Measured 2026-09-15 (`design.md` §10.1 and §11):

- **Thinking text is stripped on disk**: 70,643 thinking blocks, every one an empty string
  with only a `signature`. Nothing can search Claude's reasoning.
- **A common word matches 99% of sessions** (`review` → 2,700 of 2,728).
- **89% of tool calls are Bash**, and Bash output is 84% of what Claude reads back. The command
  string is the real record of what a session did.

## Environment

- macOS, Node 26 (`.nvmrc`), `tsx` installed globally, `uv` available. **No `bun`.**
- `better-sqlite3` 13 crashes on Node 20, so put Node 26 first on `PATH` when nvm's default is older.
- `tsx` uses a CJS transform by default — top-level `await` needs a `.mts` extension.

## Traps that already bit, and are now guarded by tests

Each of these was a real bug caught in review, not a hypothetical. If you touch the
indexer, run `npm test` — these are the cases that matter:

- **Accumulated vs recomputed columns.** `user_turns` and `active_seconds` are added to on
  every parse; `api_calls` / `peak_context` are recomputed from the `request` table. A
  rewritten transcript must reset the former, or a 2-turn session rewritten to 1 turn
  reports 3.
- **Start/last activity come from every record**, not just assistant ones. Deriving them
  from the `request` table alone drifted by up to 50 minutes on the real corpus.
- **`last_activity_at` must stay NULL**, never 0, for a session with no dated record —
  0 passes `COALESCE(last_activity_at,0) >= from` and hides the session from every filter.
- **One unreadable file must not fail the pass.** The whole sweep is a single transaction;
  an unguarded `ENOENT` rolls back everything already parsed.
- **chokidar is not viable here** (v4 has no fsevents; ~1,900 dirs → `EMFILE` → the process
  dies). Polling replaced it. Don't reintroduce a recursive watcher.
- **The context limit is per session, from config.** Hardcoding 200k in the UI made every
  percentage wrong for anyone running a long-context model.
- **Titles from outside the transcripts must survive a schema rebuild.** Enriched and desktop
  titles and the names from `claude agents --json` do not come from the
  transcripts, so `db.ts` carries them over (`carryTitles` / `restoreTitles`).
- **`procStart` has no time zone.** Claude Code moved from local time to UTC, and an exact
  string match then reported every open session as closed.

## Hard constraints

- **Read-only on `~/.claude`.** Open `O_RDONLY`. The index DB goes to
  `~/.local/state/claude-session-viewer/index.db`. Never write into `~/.claude`
  or the Claude desktop app's folder.
- **Bind `127.0.0.1` only.** There is no auth, so listening on `0.0.0.0` would expose
  your prompt text to the network.
- **No outbound network calls, no telemetry.** Session titles come from local files
  and the local `claude` command, often your own prompts; this tool is local-only by design.
