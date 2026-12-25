# Handoff — claude-session-viewer

Written 2026-09-01 by Claude Opus 5, at the end of the investigation/design pass, from
`~/GitHub/y1guo/coding-agent-configs`. This note exists so the next agent does not
re-derive what has already been verified.

## Current phase: M1, M3, M4 and M6 are built

The indexer, the Sessions, Map, Timeline and Insights views, live polling with SSE, the
optional enricher and the desktop app's titles are running. Of M2, the separate `/live`
dashboard is open; see `design.md` §8.

`/next` is a second, newer interface on the same server with its own index; see `design.md`
§13. The current one stays at `/` until Yi decides otherwise.

A six-lane self-check ran against the M1 diff and its findings were applied — including
three metric bugs that reproduce (accumulators not reset on rewrite, start/last-activity
derived only from assistant records, and a hardcoded context limit in the table).

**Before changing the indexer or any metric, read `design.md` §5 and §4.1.** Several
sections there are marked *(as built)* because measurement contradicted the original
plan; those are the truth, not the surrounding prose.

## What is decided

- **New repo**, this one. Rationale in `design.md` §2. Not up for re-litigation.
- **Stack**: TypeScript end to end — Node + Hono backend, SQLite (`better-sqlite3`),
  Vite + React frontend, hand-rolled SVG charts, polling instead of a file watcher (see the
  traps below). `design.md` §3 has the original reasoning.
- **Architecture**: one process; indexer → SQLite → Hono API → React SPA served from the
  same origin; SSE to signal index changes (the page waits for the reader, `design.md` §6.1). `design.md` §4.
- **Metric definitions are pinned** in `design.md` §5. Do not invent your own — the
  whole point of that section is that this class of tool lies to you if the definitions
  drift.
- **v1 non-goals**: transcript reading/search, any write or delete action, multi-machine
  aggregation, auth. `design.md` §6.5. Cost estimates were added later, at list prices.

## Scoping answers (2026-09-01)

1. **New repo** — yes, this one.
2. **`multica` sessions are FIRST-CLASS.** Yi uses Multica as a proxy for using Claude
   Code; those 1,891 workdirs are real usage he needs to monitor. Not noise, not hidden,
   not excluded. The full 6,106-file corpus is in scope. **This is the load-bearing
   answer** — see "The multica problem" below, and `design.md` §1.6.
3. **Dollar cost** — out of scope for v1.
4. **Live sessions** — build a **separate compact `/live` dashboard** (5–10 big cards,
   second-monitor material), in addition to pinning live rows in the table.
5. **Retention** — **mirror the filesystem.** Prune index rows when a JSONL disappears.

6. **Multica issue titles** — an **optional enricher** (`design.md` §4.4), never a
   requirement. Yi can install the `multica` CLI, but the tool must behave identically
   for someone who has never heard of Multica. Disabled by default, fails silently,
   cached. Scheduled as M6.
7. **This ships to other people.** Yi intends others to use it. That makes portability a
   standing constraint, not a feature — see below.

Deferred to after M1: default collapse density for very large groups. Needs a working
table to judge.

## ⚠️ Portability is a hard constraint

Yi's words: *"some other users who use my software might not have multica so we should
not require it."* Consequences, all of which are easy to violate by accident:

- **No hardcoded paths.** `/Users/yiguo/...` must not appear anywhere in shipped code or
  shipped defaults. Yi's own rules belong in `config.example.json`, which is an example.
- **No multica branching in core.** The indexer must not contain the string `multica` in
  a conditional. Everything workflow-specific is expressed as config: boilerplate
  patterns, extraction regexes, group rules, enrichers.
- **Zero-config must be usable.** Someone who installs this and runs it with no config
  file gets sensible group labels (auto-derived from the nearest `.git` root — see
  `design.md` §4.3) and a sensible title for every session (every ladder rung but 4 in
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
- **The `multica` CLI is not currently on this machine's PATH.** Yi can install it, but
  it is a nice-to-have that improves multica titles — never a dependency. Without it,
  label with the extracted issue UUID.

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

Measured 2026-09-15 for the search spec (`design.md` §10.1, reproduce with
`tsx scripts/measure-search-corpus.mts --fts`):

- **Searchable prose is tiny**: user prompts 8.6 MB + assistant text 24.0 MB = 32.5 MB,
  against 438 MB of tool results in a 1.9 GB corpus. An FTS5 index over the prose is
  60 MB and builds in 6 s, so content search is affordable; indexing tool results is not
  worth 7× the size.
- **Thinking text is stripped on disk.** 70,643 thinking blocks, every one an empty
  string with only a `signature`. Nothing can search Claude's reasoning.
- **A common word matches 99% of sessions** (`review` → 2,700 of 2,728). Content search
  is a ranking problem, not a filter problem.
- **Raw user input is not a valid FTS5 query.** `YIG-2363`, `100%`, `c++`, `foo:bar` and
  `(broken` all throw. Quote every term before it reaches MATCH.
- **89% of tool calls are Bash**, so file-path facets are thin (3,784 distinct
  session/file pairs from Read/Edit/Write). The Bash command string is the real record
  of what a session did.
- **Context intake is Bash output** (`tsx scripts/measure-context-intake.mts`): of
  417.9 MB of tool results, **Bash is 83.9%** (123,948 calls) and `Read` 12.9% from only
  6,403 calls — including one 570 KB result, ~140k tokens in a single tool call. Top 1%
  of sessions hold 20% of all intake; the median session takes in 29 KB. Attribution by
  tool is the answer to "why did this session burn tokens", and nothing in the UI shows
  it yet (`design.md` §11).
- **The detail panel shows no message content at all.** Metrics, context plot, agents,
  errors — but you cannot read a session, and the context plot shows when context grew
  without ever showing what grew it. This blocks both of the jobs the tool is used for.

## Environment

- macOS (darwin 25.6), Node 26 (`.nvmrc`), `tsx` installed globally, `uv`
  available. **No `bun`.**
- `tsx` uses a CJS transform by default — top-level `await` needs a `.mts` extension.
- Yi's global conventions live in `~/.claude/CLAUDE.md`. The ones that bite here:
  one-line commit messages with no footers, small focused commits, and run the
  `self-check-changes` skill before every commit and before handing work back.

## Verification fixtures for M1

Machine-specific paths, but they are the cheapest correctness tests available. Re-measure
if the sessions have since been cleaned up.

The API call counts were measured before `<synthetic>` records were excluded from calls
(design §5). If a fixture holds any, its expected count drops by that many. The same goes
for the user turns fixture and automatic messages.

| Check | Fixture | Expected |
|---|---|---|
| Dedupe | `~/.claude/projects/-Users-yiguo-GitHub-y1guo-coding-agent-configs/62acdc2a-e638-43ae-858e-cdc2692eecfd.jsonl` | 37 assistant lines → **21** API calls |
| Peak context | same file | **65,053** tokens (`input + cache_read + cache_creation`, max over deduped calls) |
| Subagent discovery | same session's `62acdc2a-…/subagents/` | **3** agents, all `general-purpose`, `spawnDepth: 1` |
| Rollup | same session | own totals ≠ with-subagents totals |
| **SDK turns** | `…-yiguo-702778b63f51-yig-1965-cbcebe39c7f9-workdir/25cc5c99-18c2-4a94-a962-2b4c88a0636b.jsonl` | **3** user turns (not 0 — `promptSource: "sdk"`) |
| SDK dedupe | same file | 197 assistant lines → **125** API calls |
| SDK peak context | same file | **176,658** tokens |
| Issue extraction | same file | issue `01a05f07-54b7-75dd-84d3-018f8eea47e9` |

## Traps that already bit, and are now guarded by tests

Each of these was a real bug caught in review, not a hypothetical. If you touch the
indexer, run `npm test` — these are the cases that matter:

- **Accumulated vs recomputed columns.** `user_turns` and `active_seconds` are added to on
  every parse; `api_calls` / `peak_context` are recomputed from the `request` table. A
  rewritten transcript must reset the former, or a 2-turn session rewritten to 1 turn
  reports 3.
- **Start/last activity come from every record**, not just assistant ones. Deriving them
  from the `request` table alone drifted by up to 50 minutes on the real corpus.
- **`last_activity_at` must stay NULL**, never 0, for a session with no assistant record —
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
