# Claude Code Session Viewer — Design Doc

Status: **M1 implemented** (2026-09-01) · Author: drafted with Claude Opus 5
Repo decision: **resolved — new repo** (`y1guo/claude-session-viewer`), see §2.
Sections marked *(as built)* were revised after implementation, where measurement
contradicted the original plan. §8 says which milestones are done.

A localhost web service that indexes `~/.claude/` and shows every Claude Code session:
sortable table, subagent hierarchy, live/idle status, timeline visualization, and
time-bucketed token/context stats.

---

## 1. What the data actually looks like

Everything below was verified against this machine's `~/.claude` on 2026-09-01, not assumed.

### 1.1 Scale

| Metric | Value |
|---|---|
| `~/.claude/projects/` size | **1.38 GB** |
| Session transcript files (`*.jsonl`) | **6,106** |
| Total JSONL lines | **447,411** |
| `type:"assistant"` lines | 218,284 |
| **Unique** assistant messages (by `message.id`) | **111,384** |
| Project directories | 1,909 (1,891 are `multica` SDK workdirs — **in scope**, see §1.6) |
| Sessions with subagents | 406 |
| Data span | ~2026-07-13 → now |

**Full cold parse in Node (`JSON.parse` every line, streaming): 4.8 s.**
That single number kills a lot of premature optimization — see §4.

### 1.2 Layout

```
~/.claude/
├── projects/<cwd-slug>/
│   ├── <sessionId>.jsonl                      # main transcript, append-only
│   └── <sessionId>/subagents/
│       ├── agent-<agentId>.jsonl              # subagent transcript
│       └── agent-<agentId>.meta.json          # {agentType, description, toolUseId, spawnDepth, parentAgentId?}
├── sessions/<pid>.json                        # LIVE session registry (see §1.5)
├── history.jsonl                              # every typed prompt: {display, timestamp, project, sessionId}
└── stats-cache.json                           # CC's own daily rollup (v3) — useful cross-check, not a source
```

`<cwd-slug>` is the cwd with `/` → `-`. It is lossy (a real `-` in a path is
indistinguishable from a separator), so **never reverse the slug** — read `cwd` off
any record inside the file instead. Every `user`/`assistant` record carries `cwd`,
`gitBranch`, `version`, `sessionId`, `entrypoint`, `userType`.

### 1.3 Record types (observed)

`assistant`, `user`, `attachment`, `last-prompt`, `queue-operation`, `atis-latch`,
`mode`, `permission-mode`, `system`, `pr-link`, `ai-title`, `bridge-session`,
`file-history-snapshot`. Only `assistant` and `user` matter for v1 metrics;
`ai-title` / `last-prompt` / `mode` / `permission-mode` are cheap session labels.

An `assistant` record's usage block:

```json
{"type":"assistant","uuid":"…","parentUuid":"…","timestamp":"2026-09-01T22:25:31.261Z",
 "sessionId":"…","version":"2.1.257","gitBranch":"main","cwd":"…","isSidechain":false,
 "requestId":"req_011Ced…","message":{"id":"msg_011Ced…","model":"claude-opus-5",
 "usage":{"input_tokens":2,"cache_creation_input_tokens":13277,"cache_read_input_tokens":26371,
          "output_tokens":379,"output_tokens_details":{"thinking_tokens":77},
          "service_tier":"standard","cache_creation":{"ephemeral_1h_input_tokens":13277,
          "ephemeral_5m_input_tokens":0}},"stop_reason":"tool_use"}}
```

### 1.4 Three traps that will silently corrupt every number

1. **Assistant records are duplicated per content block.** One API response is written
   as N lines sharing the same `message.id` and `requestId`, each carrying the *same*
   full `usage` object. In one 38-line session: 37 assistant lines, 21 unique
   `message.id`. Globally: 218,284 lines → **111,384 real API calls**. Summing usage
   per line inflates tokens ~2×. **Dedupe on `message.id` before any arithmetic.**
2. **Subagent tokens are not in the parent file.** They live only under
   `<sessionId>/subagents/`. Parent-session totals therefore *undercount* real spend;
   a rollup that includes descendants is a separate, explicitly-labeled number.
3. **Context size ≠ token spend.** The context window occupied by a request is
   `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` (cache reads
   are the bulk of it and are cheap). Billable-weighted tokens are a different formula.
   Two distinct metrics; never mix.

### 1.5 Liveness — better than a mtime heuristic

`~/.claude/sessions/<pid>.json` is a live registry, written by each running CC process:

```json
{"pid":41345,"sessionId":"ec21c084-…","cwd":"/Users/yiguo/GitHub/y1guo/coding-agent-configs",
 "startedAt":1788301018094,"procStart":"Tue Sep  1 22:16:55 2026","version":"2.1.257",
 "kind":"interactive","entrypoint":"cli","name":"coding-agent-configs-6d",
 "status":"busy","updatedAt":1788301528705,"bridgeSessionId":"session_0185u5…"}
```

Gives us for free: **busy / idle status**, human-readable session name, entrypoint
(`cli` vs `sdk-cli`), and CC version. Caveats found in practice:
- Files can go stale after a crash. Validate with `kill(pid, 0)` **and** match
  `procStart` against the OS process start time — a recycled PID would otherwise
  show a dead session as live. (`procStart` exists precisely for this.) It has no zone:
  older versions wrote local time and 2.1.355 writes UTC, so either reading must match.
- `sdk-cli` entries omit `status`/`updatedAt` (the multica workdir session did).
  Those get `running` (pid alive) rather than busy/idle.

Status ladder: `busy` → `idle` (pid alive) → `recent` (mtime < 5 min, no pid) → `ended`.

### 1.6 The `multica` sessions are first-class — and they are the hard case

Yi drives Claude Code *through* Multica, so these 1,891 workdirs are real usage that must
be monitored, not noise. That makes them the design's hard case rather than a filter
target, because every convenient identifier is missing:

| Signal | Interactive CLI session | `multica` SDK session |
|---|---|---|
| `ai-title` record | present | **never** (0 of 300 sampled) |
| First prompt | the real ask | **identical boilerplate** — "You are running as a local coding agent for a Multica workspace." |
| `gitBranch` | real branch | **`HEAD`** (detached) — useless |
| `cwd` | the repo | `…/<workspaceId>/<taskId>/workdir` |
| `promptSource` | `typed` | **`sdk`** |

Path shape (read from the record's `cwd`, never the slug):
`/Users/yiguo/multica_workspaces_desktop-api.multica.ai/<workspaceId>/<taskId>/workdir`,
where `<taskId>` takes three observed forms: bare hex (292/398 sampled), `task-<hex>`
(87), and `yig-<num>-<hex>` (19). **One session per task dir** — 299 of 300 dirs held
exactly one `.jsonl`, so task ↔ session is 1:1 and the task ID is a stable key.

Identity that *is* recoverable, in priority order (this is the title ladder in §5):
- **Multica issue ID** — 46 of 200 sampled sessions carry
  `Your assigned issue ID is: <uuid>` in the bootstrap prompt. Extract by regex.
- **`pr-link` records** — `{prNumber, prUrl, prRepository}`, e.g. `HeyRevia/ace#2271`.
  High value but rare: 7 of 300 sampled sessions.
- **Task ID** from the cwd path.

**None of this belongs in the core.** This tool is intended to be usable by people who
have never heard of Multica, so every fact above is expressed as *configuration and an
optional enricher plugin* (§4.5), never as branching inside the indexer. The core sees a
boilerplate-stripping regex and a title-extraction pattern; it does not know what
Multica is. The `multica` CLI is not required, and is not installed on this machine
today.

---

## 2. Which repo? — **new repo** (decided)

**Resolved 2026-09-01: new repo.** `y1guo/claude-session-viewer`, cloned to
`~/GitHub/y1guo/claude-session-viewer`. The rationale is kept below as a record of why.

`coding-agent-configs` is a *declarative config* repo. `setup.sh` symlinks its contents
into `~/.claude/`; everything in it is prompts, settings, hooks, and small launchd glue.
The one service precedent — `launchd/scheduler` — is ~200 lines of `tsx` that exists to
run the configs. A web app is a different animal: a `package.json` dependency tree, a
Vite build, a frontend, its own tests and release cadence. Dropped in here it would
outweigh everything else in the repo by an order of magnitude and make `setup.sh`'s
"symlink these files" model incoherent.

Two more reasons:
- **Zero coupling.** The viewer reads `~/.claude/projects/**`. It does not read one file
  from this repo. Nothing forces them to share a history.
- **Shareable.** This tool is generically useful to any Claude Code user; the configs
  are personal. Separate repos let the viewer be public without auditing personal prompts.

Cost of splitting: two clones on a new machine. Mitigate by adding one line to this
repo's README pointing at the viewer, and keeping the viewer's launchd plist + install
script *inside the viewer repo* (self-contained, unlike `launchd/scheduler`).

**If you'd rather keep one repo**, the least-bad shape is `services/session-viewer/`
with its own `package.json`, and an explicit note in `setup.sh` that it is out of scope
for symlinking. I'd still push back — but it is workable.

---

## 3. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript everywhere** | One set of types shared by indexer, API, and UI. Runs on Node 26 (`.nvmrc`). Node parses the whole corpus in 4.8 s — Python + `orjson` buys nothing. |
| Backend | **Hono** on Node | Tiny, typed, fine for a localhost read-only API. |
| Store | **SQLite** (`better-sqlite3`) | Synchronous, no server, and it turns "stats over a date range grouped by week" into one `GROUP BY`. (`node:sqlite` is a zero-dependency alternative but still experimental; not worth the churn.) |
| Frontend | **Vite + React + TS** | |
| Table | **hand-rolled** *(as built)* | Sorting, filtering and paging are all server-side, so a table library had nothing left to do. TanStack Table was planned and dropped as unused weight. |
| Charts | hand-rolled **SVG** *(as built)* | M1 needs one sparkline. Revisit a chart library at M3 when the stats panels arrive; follow the `dataviz` skill then. |
| Watch | **polling, no watcher** *(as built)* | chokidar v4 dropped its fsevents backend, so a recursive watch opens a file descriptor per directory — with ~1,900 project dirs that dies with `EMFILE` and takes the process down. Live sessions are polled every 2 s (a handful of files, located via the live registry) and a full sweep runs every 30 s. See §4.1. |

---

## 4. Architecture

```
  ~/.claude/projects/**.jsonl ─┐
  ~/.claude/sessions/*.json  ──┤
  claude agents --json       ──┤
  desktop app session titles ──┼─▶  Indexer  ──▶  SQLite (~/.local/state/claude-session-viewer/index.db)
  2s live poll / 30s sweep ────┘   (tail-parse)         │
                                                        ▼
                                   Hono API (127.0.0.1:7788)  ── SSE ──▶  React SPA
```

Single process; the SPA is served as static assets from the same origin. One command
(`npm start`) brings it up; `npx open-cli http://localhost:7788` or a `--open` flag.

### 4.1 The indexer

Transcripts are **append-only**, which is the whole design lever:

- `file` table stores `path, size, mtime, bytes_parsed, session_id, agent_id, last_ts`.
- On scan: `stat` each file. Unchanged → skip. Grew **with a forward mtime** → seek to
  `bytes_parsed` and parse only the tail. Anything else — smaller, or an mtime that moved
  backwards — is a rewrite: forget the file and re-read it whole.
- **A rewrite must also reset the accumulated columns** (`user_turns`, `active_seconds`,
  `started_at`, `last_activity_at`) and the session's `turn` rows. Those are added to per parse rather than recomputed
  from the `request` table, so without a reset a re-parse stacks on stale totals.
- Cold build **~35 s measured** on a 1.4 GB / 6,200-file corpus; incremental sweep
  **~430 ms**, nearly all of it `stat` calls. *(as built — the 10–15 s estimate was low.)*
- Each target is parsed inside its own `try`: transcripts are deleted and rewritten
  constantly, and the pass is one transaction, so an unguarded `ENOENT` would roll back
  every file already parsed.
- Version the schema (`PRAGMA user_version`); on a bump, drop and rebuild — a rebuild is
  a one-off ~35 s, so migrations are never worth writing.
- Never write to `~/.claude` or the desktop app's folder. The DB lives in `~/.local/state/`. This is strictly a reader.

### 4.2 Schema *(as built — generated from `src/server/db.ts`)*

```sql
CREATE TABLE file (
  path          TEXT PRIMARY KEY,
  size          INTEGER NOT NULL,
  mtime         INTEGER NOT NULL,
  bytes_parsed  INTEGER NOT NULL,
  session_id    TEXT,
  agent_id      TEXT,
  last_ts       INTEGER
);

CREATE TABLE request (
  message_id      TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  agent_id        TEXT,
  source_file     TEXT NOT NULL,
  ts              INTEGER NOT NULL,
  model           TEXT,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  cache_read      INTEGER NOT NULL DEFAULT 0,
  cache_creation  INTEGER NOT NULL DEFAULT 0,
  cache_creation_5m INTEGER NOT NULL DEFAULT 0,
  cache_creation_1h INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  thinking_tokens INTEGER NOT NULL DEFAULT 0,
  context_tokens  INTEGER NOT NULL DEFAULT 0,
  stop_reason     TEXT,
  service_tier    TEXT,
  speed           TEXT,
  inference_geo   TEXT,
  web_search_requests INTEGER NOT NULL DEFAULT 0,
  effort          TEXT,
  -- Estimated USD for this one response; null when the model has no known price. Priced
  -- per request because cache TTL, speed and inference geography all vary per request.
  -- Re-priced whenever the price table changes (see indexer.pricingSignature).
  cost_usd        REAL
);
CREATE INDEX request_ts ON request(ts);
CREATE INDEX request_session ON request(session_id, ts);
CREATE INDEX request_file ON request(source_file);

CREATE TABLE turn (              -- one row per counted prompt, so a replayed one counts once
  session_id TEXT NOT NULL,
  uuid       TEXT NOT NULL,
  PRIMARY KEY (session_id, uuid)
) WITHOUT ROWID;

-- Errors Claude Code showed in place of a response (session limit, expired auth, 529…).
-- Not requests: they have no usage and must not count as calls.
CREATE TABLE api_error (
  message_id  TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  agent_id    TEXT,
  source_file TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  text        TEXT NOT NULL
);
CREATE INDEX api_error_session ON api_error(session_id, ts);
CREATE INDEX api_error_file    ON api_error(source_file);

CREATE TABLE session (
  session_id       TEXT PRIMARY KEY,
  file_path        TEXT,
  cwd              TEXT,
  project_group    TEXT,
  git_branch       TEXT,
  cc_version       TEXT,
  entrypoint       TEXT,
  ai_title         TEXT,
  custom_title     TEXT,
  claude_name      TEXT, -- names.ts
  desktop_title    TEXT,
  first_prompt     TEXT,
  intro_prompt     TEXT,
  -- Recorded links only (design §12); a session with neither has no known origin.
  parent_session_id TEXT,
  coordinator_id   TEXT,
  project_id       TEXT,
  project_name     TEXT,
  pr_repository    TEXT,
  pr_number        INTEGER,
  enriched_title   TEXT,
  enrich_key       TEXT,
  enrich_attempted_at INTEGER,
  started_at       INTEGER,
  last_activity_at INTEGER,
  user_turns       INTEGER NOT NULL DEFAULT 0,
  active_seconds   REAL NOT NULL DEFAULT 0, -- added to every few seconds while live; rounded only when read
  api_calls        INTEGER NOT NULL DEFAULT 0,
  peak_context     INTEGER NOT NULL DEFAULT 0,
  -- The model of the request that hit peak_context. The context % must be measured
  -- against THAT model's window; the session's model list is unordered, and its first
  -- entry may have no known window and silently fall back to the default 200k limit,
  -- reporting a 213k peak as 100% of a 1M window.
  peak_model       TEXT,
  final_context    INTEGER NOT NULL DEFAULT 0,
  output_tokens    INTEGER NOT NULL DEFAULT 0,
  input_tokens     INTEGER NOT NULL DEFAULT 0,
  cache_read       INTEGER NOT NULL DEFAULT 0,
  cache_creation   INTEGER NOT NULL DEFAULT 0,
  models           TEXT NOT NULL DEFAULT '[]',
  rollup_calls     INTEGER NOT NULL DEFAULT 0,
  rollup_peak      INTEGER NOT NULL DEFAULT 0,
  rollup_output    INTEGER NOT NULL DEFAULT 0,
  agent_count      INTEGER NOT NULL DEFAULT 0,
  -- Estimated USD: request.cost_usd summed, stored here so the table can sort on it.
  cost_usd         REAL,
  rollup_cost_usd  REAL
);
CREATE INDEX session_last ON session(last_activity_at DESC);
CREATE INDEX session_group ON session(project_group);
CREATE INDEX session_parent ON session(parent_session_id);

CREATE TABLE agent (
  agent_id         TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL,
  parent_agent_id  TEXT,
  spawn_depth      INTEGER NOT NULL DEFAULT 1,
  agent_type       TEXT,
  description      TEXT,
  tool_use_id      TEXT,
  started_at       INTEGER,
  last_activity_at INTEGER,
  api_calls        INTEGER NOT NULL DEFAULT 0,
  peak_context     INTEGER NOT NULL DEFAULT 0,
  output_tokens    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX agent_session ON agent(session_id);

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);

-- Prompt lines that recur verbatim across many sessions. Automated harnesses open every
-- session with the same preamble, which makes it useless as a title; this table is how we
-- learn that from the data instead of hardcoding any particular tool's wording.
CREATE TABLE boilerplate (line TEXT PRIMARY KEY, sessions INTEGER NOT NULL);
```

`session`/`agent` are derived rollups — cheap to recompute from `request` after each
incremental parse, so no risk of drift.

Live status is **not** stored: `sessions/*.json` + `kill -0` is read on request. It is
microseconds and always fresh.

### 4.3 Project grouping (this matters more than it sounds)

~1,980 sessions in one flat list is unusable, and most of them are `multica` task workdirs
whose directory names are UUID soup. Grouping is what makes the table readable — and
since `multica` sessions are in scope (§1.6), it has to *work* for them rather than hide
them.

**The default must work for someone who has never edited a config**, so grouping is
derived automatically *(as built — the `.git`-walk plan below was replaced)*:

The label is **the deepest path segment that actually names something** — skipping
container directories (`workdir`, `src`, `checkout`, …) and opaque generated ids (any
segment containing a run of 8+ hex characters, which catches uuids, `task-00309d4b6083`
and `yig-1965-cbcebe39c7f9` alike, while leaving `patient360` and `coding-agent-configs`
alone).

A single segment rather than `parent/child` is the point: a repo lands in the *same*
group whether it ran in a permanent checkout at `~/GitHub/Org/repo` or in a throwaway
workspace at `.../<task-id>/workdir/repo`. The original `.git`-root plan produced
`workdir/repo` for the latter and split the two apart. Measured on the real corpus this
took the label count from **1,804 (useless) to 34**.

The trade-off is that two same-named repos under different orgs collapse into one group.
Checked against the real corpus: no such collision exists there, so the simpler rule
stands; users who need `Org/repo` precision add a rule in config. Users who want
different buckets override with regex rules, where named captures fill `{placeholders}`:

```json
{
  "groups": [
    { "label": "multica/{task}",
      "match": "^.*/multica_workspaces[^/]*/(?<ws>[^/]+)/(?<task>[^/]+)/workdir" },
    { "label": "HeyRevia/{repo}",
      "match": "^/Users/yiguo/GitHub/HeyRevia/(?<repo>[^/]+)" }
  ],
  "port": 7788,
  "modelContextLimits": { "claude-opus-5": 1000000, "default": 200000 }
}
```

Rules are tried in order; the auto-derivation is the fallback. The example above ships as
`config.example.json`, **not** as a shipped default — no user's paths are baked into the
product. (Note the multica pattern is anchored on the workspace directory shape, not on
`/Users/yiguo`, so it works for any Multica user who copies it.)

Config lives at `~/.config/claude-session-viewer/config.json` and is optional. Groups
are a first-class filter dimension across table, timeline, and stats.
Any group large enough to swamp the table (`multica` here, at 1,891 task rows) is
browsed **collapsed** — one row per day or per workspace, expanding to individual
sessions. That is a generic size threshold, not a multica special case. No group is
hidden by default.

### 4.4 Enrichers (optional, pluggable, off by default)

Some session families carry identity that only an external tool can resolve — a ticket
UUID that means nothing without the tracker. Rather than hardcode one workflow, the core
exposes an **enricher** contract:

```jsonc
// ~/.config/claude-session-viewer/config.json
{
  "enrichers": [
    {
      "name": "multica",
      "enabled": false,                                  // opt-in, always
      "when": { "cwdMatches": "multica_workspaces" },    // which sessions it applies to
      "extract": "Your assigned issue ID is: (?<issueId>[0-9a-f-]{36})",
      "command": ["multica", "issue", "get", "{issueId}", "--output", "json"],
      "titleFrom": "title",                              // dotted path into the command's JSON stdout
      "timeoutMs": 5000
    }
  ]
}
```

Rules the implementation must hold to:

- **Disabled by default.** A fresh install runs no enricher and makes zero network
  calls. Enabling one is a deliberate edit by the user, who thereby accepts that the
  named command may reach the network (§7).
- **Absent binary is not an error.** If the command is missing, times out, or exits
  non-zero, the enricher is skipped and the title falls back down the §5 ladder. It must
  never block indexing, and it must never fail a page load.
- **Cached in SQLite**, keyed by the extracted id, with the resolved title stored on the
  session row. Resolve once, not per render. **Failures are recorded too** (an attempt
  timestamp, retried after 24 h) — otherwise an enabled enricher whose binary is missing
  re-spawns hundreds of processes on every pass, forever.
- **Captures are validated before they become argv.** `execFile` with an argument vector
  is immune to shell metacharacters, but a value beginning with `-` would still be read as
  an *option* by the nominated command, so ids are restricted to identifier characters.
- **Out of band.** Enrichment runs after the index pass, not inside it, so a slow or
  hanging CLI cannot delay the table.
- **Generic.** `multica` is simply the first config entry, shipped in
  `config.example.json` and disabled. Anyone can point the same three fields at Jira,
  Linear, or a shell script.

### 4.5 API

| Endpoint | Purpose |
|---|---|
| `GET /api/sessions?from&to&group&sort&dir&q&live&limit&offset` | table rows, server-sorted/filtered *(as built: `offset` paging; `live=1` keeps only sessions with a running process)* |
| `GET /api/sessions/:id` | one session + its agent tree + model / effort / calls / cost per agent + per-request series + API errors |
| `GET /api/timeline?from&to&group` | bars for the Gantt (sessions + nested agents) |
| `GET /api/stats?from&to&bucket=hour\|day\|week\|month&group&by=model\|group` | bucketed aggregates |
| `GET /api/lineage?from&group` | *(as built)* sessions joined by a recorded link, plus a count of those without one (§12) |
| `GET /api/status` | *(as built)* index size and the last pass, for checking by hand; the UI does not use it |
| `GET /api/live` | current `sessions/*.json` ∩ live pids |
| `GET /api/events` (SSE) | *(as built)* named event `reindexed` with `{scope, parsed, ms}`; the client marks that there is something new and refetches when the reader refreshes (§6.1) |

All filter state lives in the URL query string so views are linkable and refresh-safe.

---

## 5. Metric definitions

Ambiguity here is the main way this kind of tool ends up lying to you, so they're pinned:

- **Start** = `min(timestamp)` across the transcript, **not** file birth time (`--resume`
  appends to the same file, and a resumed session's file ctime is meaningless).
- **Last updated** = `max(timestamp)`.
- **Wall duration** = last − start. Meaningless for a session you left open overnight,
  so also:
- **Active time** = sum of inter-message gaps **≤ 5 min** (configurable), with the messages
  in time order. This is the number that answers "how long did I actually spend."
  Transcripts are not written in time order: adding up gaps in file order gave 130 hours
  instead of 92 on 2026-12-23, and some sessions seemed active for longer than they lasted.
- **User turns** = prompts a person or program sent: `user` records with `promptSource`
  `typed` (interactive), `slash`, or **`sdk`** (Multica and other SDK sessions), except
  automatic messages. A message is automatic when `promptSource` is `system`, `isMeta` is
  true, or `origin.kind` is `task-notification` (a background task's report, which can
  carry `sdk`). On 2026-12-23 those were 1,112 of 1,853 records with a `promptSource`;
  counting them gave one session 213 turns instead of 2. A transcript can replay its own
  history, so a record `uuid` counts once per session.
  Records *without* `promptSource` are tool results and must not be counted: across 200 recent
  sessions the split was 5,991 without / 399 `sdk` / 12 `typed`. **Filtering to
  `typed` only would report 0 turns for every `multica` session** — the single easiest
  way to make this tool silently wrong.
- **Title** — first hit in this ladder. Only rungs 4 and 6 involve config, so the core
  carries no knowledge of any particular workflow (see §1.6, §4.4):
  1. The name you gave the session, if any (`custom-title` record).
  2. The name `claude agents --json` gave the session, the supported way to read it. The command
     lists only open sessions, so every sweep saves their names. Placeholders such as `my-app-3f`
     do not count, nor does a repeat of the generated title (rung 5).
  3. The title the Claude desktop app shows, for sessions the command never named. Project
     threads have no title record in their transcript, so this is read from the app's own folder
     (`claude-code-sessions/**/local_*.json`: session id and title only, read-only). A title that
     changes there replaces the saved name: it was renamed, perhaps while closed.
  4. **Enricher result**, if an enabled enricher matched and resolved one (§4.4). *(as
     built: an explicitly configured tracker title outranks a generated one.)*
  5. `ai-title` record, if any. Here and in rungs 2 and 3, the app's stock name "Local session (from
     a project)" does not count as a title.
  6. First user-turn prompt (as defined above), skipping **learned boilerplate** — lines that open many
     different sessions carry no identity, so they are detected from the corpus itself and
     skipped (`boilerplate` table). A configured `extract` pattern wins if one matches. A
     prompt that arrived inside an agent's relay or wake markup is unwrapped first, so the
     title is the person's own sentence; a relay note that opens `Task: …` is used before the
     message cited with it. If this prompt yields nothing, the session's opening
     message is tried the same way. In a session a coordinator started, that opening message
     goes first: the first prompt there is only a later follow-up.
  7. `pr-link` record → `{prRepository}#{prNumber}`.
  8. Last meaningful path segment of `cwd` (the task/workdir id).
  9. Short session ID.

  Every rung but 4 works with no configuration at all. A user with no config file gets
  a sensible title for every session; a user with one gets a better title for the
  families they care about.
- **API calls** = distinct `message.id`, excluding `<synthetic>` records. Claude Code writes
  those itself: errors shown in place of a response (`isApiErrorMessage`: session limit,
  expired auth, 529) and placeholders like "No response requested." They carry zero usage,
  so counting them adds phantom calls and zero-context points. Errors are kept in
  `api_error` and marked on the detail panel's context plot; placeholders are dropped.
- **Context tokens** (per call) = `input + cache_read + cache_creation`.
  - **Peak context** = max over the session's calls. This is "how close did I get to
    the wall" — the number you actually asked for.
  - **Final context** = last call's value.
  - **Context %** = peak ÷ the window of the model that **produced that peak** (stored as
    `session.peak_model`). Using the session's first-listed model instead is wrong: the
    model list is unordered, and an entry with no known window silently falls back to the
    200k default — that reported a 213k peak on
    Opus 5 as *100% of 200k* rather than 21% of 1M. Windows for the current models ship in
    `DEFAULT_CONTEXT_LIMITS`, with the same longest-prefix fallback the price table uses,
    and are overridable via `modelContextLimits`.
- **Token spend** = `output` + `input` + `cache_creation` + `cache_read`, reported as
  four separate series, never one summed number (they differ ~10× in cost).
- **Rollup vs own**: every session shows `own` (main transcript) and `with subagents`
  (+ all descendants), clearly labeled.

- **Estimated cost** — priced **per request** at that request's own model, then summed.
  Per request, at the model's input price *p* (USD / MTok):
  `input·p + cache_write_5m·1.25p + cache_write_1h·2p + cache_read·r·p + output·o`,
  times 1.1 when `usage.inference_geo` is `"us"`, plus $0.01 per
  `server_tool_use.web_search_requests`. `r` is 0.1, except 0.025 on
  Fable 5.1 and 5.2 and 0.05 on Opus and Sonnet 5.5 and 5.6. When `usage.speed` is
  `"fast"` and the model has fast pricing (Fable 5.2, Opus 5.6, 5.5, 5 and 4.8), *p* and
  *o* are the fast rates, with the cache multipliers stacking on top; on other models
  fast bills at standard rates. On Haiku 5.5 a prompt over 100,000 tokens has its own *p*
  and *o*. The table is `DEFAULT_PRICING` in `src/server/pricing.ts`. 1-hour writes are
  `usage.cache_creation.ephemeral_1h_input_tokens`; 5-minute writes are the rest of
  `cache_creation_input_tokens`, so a response without that breakdown is all 5-minute
  writes, the API default. Claude Code writes the main agent's cache with a 1-hour TTL and
  subagents' with 5 minutes (measured 2026-09-14). Stored on `request.cost_usd` and summed onto
  the session row (so the table can sort on it) as two numbers: `cost_usd` for the
  session's own requests and `rollup_cost_usd` including every subagent. A subagent's cost
  is its own requests only, excluding the subagents it spawned. A model with no known price contributes **nothing** rather than
  a guess, so a partially-priced session reports a partial figure. Priced at Anthropic API
  **list rates**: on a subscription this is a yardstick for comparing sessions, not a bill —
  and the UI says so next to the number, not in a footnote. `showCost: false` hides it
  everywhere. Because the value is stored, a change to the price table *or to the formula*
  must invalidate it: `indexer.pricingSignature` fingerprints the merged table, the
  multipliers, and `PRICING_REVISION`, and re-prices every request and session when it moves.
- **Effort** — the thinking effort a request ran at: the record's `perTurnEffort` when
  present, else its `effort`. Null when neither is recorded (so far: every Haiku 4.5 request). An agent that switched model or effort mid-run is listed once per
  combination, never collapsed to one value.

---

## 6. UI

### 6.1 Views *(as built, 2026-12-23)*

Four views on one index, reached from a sidebar that also holds the folder filter:

| View | Path | Answers |
|---|---|---|
| **Sessions** | `/` | "What is running, and what happened today?" |
| **Map** | `/map` | "Which session started which?" (§12) |
| **Timeline** | `/timeline` | "What did my week look like?" |
| **Insights** | `/insights` | "How much, how often, trending where?" |

- Sessions is a list grouped by day with open sessions first. Sessions that another one
  started sit under it, and three or more siblings with the same name fold into one row.
  Sorting by anything but last activity drops the day groups.
- Selecting a session anywhere opens the same inspector on the right.
- `⌘K` or `/` jumps to a session, folder or view.
- **The page holds still by default.** Busy sessions change the index every few seconds, and a
  list that follows them reorders under the reader. `reindexed` only puts a dot on the refresh
  button; the reader refreshes, or picks every 5s, 15s, 30s or 1m (kept in the browser).
  Changing view, range or folder loads everything again.
- The path, range, folder, filter, sort and open session all live in the URL.
- Color carries meaning only: open (green), waiting (amber), high context (red), and the
  chart series. Light and dark follow the system unless the sidebar says otherwise.
- Cost is cross-cutting, not its own view.

### 6.2 Live dashboard (separate view)

A dedicated `/live` route, not just pinned rows: 5–10 large cards, one per running
session, meant to be left open on a second monitor. Each card shows the session name
from `sessions/<pid>.json`, busy/idle state, project group, elapsed time, current
context tokens against the model limit, and last activity ("42 s ago"). Cards reorder so
`busy` floats to the top; SSE drives updates so it never needs a refresh. Empty state
says "nothing running".

The table *also* pins live sessions to the top with a status dot — that's free once
liveness is computed, and the two views serve different moments.

### 6.3 Timeline (the visualization)

Horizontal Gantt, one swimlane per project group, one bar per session, subagent bars
nested inside the parent's row and drawn at their real spawn/finish times. Bar length =
wall duration; fill opacity or a segment overlay = active time; color = model or status;
brush to zoom, click to open the detail panel. Live sessions get a pulsing right edge.

This is where the shape of your day shows up — parallel sessions, subagent fan-out,
long-idle sessions — in a way the table cannot. Hand-rolled SVG, ~300 lines.

### 6.4 Stats

Controls: date range picker **plus** a bucket selector (hour/day/week/month), because
you want both "this week in detail" and "the last 3 months by week". Presets: 24h / 7d /
30d / all.

Panels:
1. **Tokens over time** — stacked bars per bucket, split by output / input /
   cache-creation / cache-read (toggleable), optionally grouped by model.
2. **Activity distribution** — day × hour heatmap of active minutes. Directly answers
   "when do I actually work."
3. **Context window distribution** — histogram of per-session peak context, with p50 /
   p90 / max markers. Tells you whether you're routinely running near the limit.
4. **Context growth curve** — for a selected session, context tokens per API call over
   time. Makes compaction points and context bloat visible.
5. **Scoreboard** — sessions, API calls, active hours, peak context ever, most-used
   model, busiest day, subagents spawned.

Every panel respects range + group filters.

### 6.5 Non-goals for v1

Transcript reading/search (that's a different product — CC has `--resume`), any write
or delete action, multi-machine aggregation, auth, and **archiving** — the index mirrors the filesystem, so a session whose
JSONL you delete disappears from the viewer too (decided 2026-09-01; the indexer prunes
rows for files that vanish).

---

## 7. Security & operational notes

- Bind **127.0.0.1 only**. No auth, so it must never listen on `0.0.0.0`.
- Read-only on `~/.claude` and the Claude desktop app's session files (id and title only); opened `O_RDONLY`, DB written elsewhere.
- **No telemetry, ever.** Session titles and prompt-derived fallbacks are your own
  prompt text and never leave the machine.
- **Zero outbound network calls in the default configuration.** The only escape hatch is
  an enricher (§4.4), which is disabled by default and runs a command the user chose and
  wrote down themselves. Enabling one is informed consent that *that* command may reach
  the network; the viewer itself still opens no sockets outbound. `claude agents --json`, which
  every sweep runs, was checked to work with the network denied. Enricher subprocesses
  get a timeout, their failures are swallowed, and their arguments are built from regex
  captures — never by interpolating raw transcript text into a shell (**no shell: spawn
  argv directly**).
- Optional `launchd` plist (in the viewer repo) for keep-alive on login; without it,
  `npm start` on demand is fine — cold index is ~15 s.

---

## 8. Plan

**M1 — Indexer + table (the 80%).** Walker, tail-parser, dedupe, SQLite, sessions/agents
rollup, liveness, `/api/sessions`, React table with sort/filter/expand.
*Done when*: **every session** (multica included) is listed with correct turns, peak
context, group labels, and live status — with a non-degenerate title for the multica
ones. Note the corpus is ~1,980 *sessions* across ~6,200 transcript **files**; the
difference is ~4,230 subagent transcripts. **Done.**

**M2 — Live dashboard.** *(polling + SSE + the busy/idle dot landed with M1.)* Remaining:
the standalone `/live` view (§6.2). Open sessions are pinned first in the list.

**M3 — Overview (now Insights).** *(Done.)* `/api/stats` with hour/day/week/month bucketing, cost
estimation, and the Overview tab: hero cost figure, six stat tiles, context-re-read and
new-token column charts, day×hour heatmap, peak-context histogram, and by-project /
by-model breakdowns.

Two things learned building it: **cache reads run ~20× everything else**, so a single
four-series stack renders three of them as invisible slivers — the token charts are split
in two, each with one honest scale, never a second y-axis. And the categorical palette is
validated with the dataviz validator in both themes rather than eyeballed.

**M4 — Activity (now Timeline).** *(Done.)* The tier-2 view: an SVG Gantt with one swimlane per project
group, greedy lane packing (sequential sessions share a lane, concurrent ones stack — the
parallelism is the point), subagents on a thin rail under their parent at their real
spawn/finish times, and click-through to the same detail panel the table uses.

Two details worth keeping: bars are **clamped to the plot** and drawn at reduced opacity
when the session began before the window, so clipping is visible rather than silently
misleading; and the render is **capped at 400 sessions** with the omitted count shown,
because a Gantt with thousands of bars is neither readable nor fast.

**M5 — Polish & portability.** *(Config, presets, README and the LaunchAgent are in.)* Config loading + group rules, `config.example.json`,
presets, keyboard nav, README, launchd plist. Verify a **zero-config** run produces
sensible groups and titles on a machine that is not Yi's — no hardcoded paths anywhere in
the shipped defaults.

**M6 — Enrichers (optional).** *(Done.)* The §4.4 contract plus the multica entry in
`config.example.json`, disabled. Only worth building if the id-only titles from M1 prove
annoying in practice.

M1 is the one that has to be right; the rest is additive. Correctness checks worth
writing as tests: dedupe (37 lines → 21 calls on the known fixture), peak context on a
known session (65,053), subagent rollup ≠ own totals, and **an SDK session reporting
non-zero user turns** (the `promptSource: "sdk"` trap in §5).

---

## 9. Scoping decisions (2026-09-01) and what remains

Resolved:

1. **New repo** — yes. `y1guo/claude-session-viewer` (§2).
2. **`multica` sessions** — **in scope as first-class sessions.** Yi uses Multica as a
   proxy for using Claude Code, so they are real usage to monitor. Not hidden, not
   excluded. This is why §1.6 and §4.3 exist, and why the corpus stays at 6,106 files.
3. ~~**Dollar cost** — out of scope for v1.~~ **Reversed 2026-09-02: in scope.** Shown as
   an explicit *estimate at API list prices*, with the caveat in the UI next to the number
   rather than in a footnote — on a subscription it is a yardstick for comparing sessions,
   not a bill. Prices live in `src/server/pricing.ts`, are overridable via
   `modelPricing`, and an unpriced model contributes nothing rather than guessing.
   `showCost: false` hides it entirely.
4. **Live sessions** — a **separate compact dashboard** at `/live` (§6.2), *plus* the
   free pinning in the table.
5. **Retention** — **mirror the filesystem.** Deleted transcripts disappear from the
   index; the indexer prunes rows whose file is gone.
6. **Multica issue titles** — resolved as an **optional enricher** (§4.4), not a
   requirement. Yi can install the `multica` CLI; the tool must work identically without
   it. Disabled by default, degrades silently, cached. Scheduled as M6.
7. **This software will be used by people other than Yi.** Therefore: no hardcoded
   paths, no multica branching in core, zero-config must produce a usable table (§4.3
   auto-grouping, §5 ladder rungs that need no config), and anything workflow-specific
   lives in `config.example.json`. This is now a standing constraint on every milestone,
   not a feature.

Still open:

- **Group collapse density.** Now with numbers: **1,758 of ~1,980 sessions** land in the
  single `multica_workspaces…` group — the ones whose cwd never moved into a repo. The
  other 33 groups are small and readable. So the question is narrower than it was: what
  should that one bucket collapse by (per day? per workspace?), and is a "Load more"
  pager enough in the meantime? Best answered by using the table.

## 10. Search (specified 2026-09-15, not yet scheduled)

Today's search box is a single `LIKE '%q%'` over four metadata columns. It was never
designed; it accreted. This section specifies what it should become. Nothing here is
scheduled — it is the target to build toward, in the stages of §10.9.

### 10.1 What the corpus actually contains

Measured over the whole corpus, reproducible with
`tsx scripts/measure-search-corpus.mts --fts`:

| | records | bytes |
|---|---|---|
| transcripts | 6,946 files (2,730 session + 4,216 subagent) | 1.9 GB |
| user prompts (`promptSource` present) | 4,327 | 8.6 MB |
| assistant prose | 26,566 | 24.0 MB |
| thinking blocks | 70,643 | **0 B — text is stripped on disk**, only `signature` survives |
| `tool_use` inputs | 137,413 | 45.1 MB (Bash is 122,091 of them) |
| tool results | 143,553 | 438.3 MB |

FTS5 prototypes over that corpus:

| indexed | rows | text | index | build |
|---|---|---|---|---|
| prose (user + assistant) | 30,891 | 32.5 MB | **60.3 MB** | 6.1 s |
| prose + Bash command strings | 152,983 | 67.4 MB | **124.8 MB** | 7.2 s |

Query latency on the prototype: **0–15 ms**, including `COUNT(DISTINCT session_id)`
across the whole index. Selectivity is the interesting number:

| query | matching sessions |
|---|---|
| `review` | 2,700 / 2,728 (99%) |
| `rate limit` | 47 (2%) |
| `wal checkpoint` | 1 (0%) |

Six consequences, each of which forces part of the design:

1. **Prose is small.** 32.5 MB of it. Full-content search costs ~60 MB beside a 105 MB
   index and 6 s of build time. There is no reason not to have it.
2. **Tool results are 93% of the bytes and almost none of the recall value.** Nobody
   searches for a directory listing. They are never indexed by default.
3. **Thinking text is not on disk.** Any feature premised on searching Claude's reasoning
   is impossible, not merely unbuilt. Don't promise it.
4. **A common word matches 99% of sessions.** This is the finding that reshapes the
   feature: once content is searchable, search stops being a filter and becomes a
   *ranking* problem. A box that returns 2,700 rows has answered nothing.
5. **Raw input cannot be handed to FTS5.** Of eight ordinary strings, five throw:
   `YIG-2363` → `no such column: 2363`, `100%` → `syntax error near "%"`, likewise
   `c++`, `foo:bar`, `(broken`. MATCH takes a query language, not a string. Every term
   must be quoted on the way in, which means **the query language has to be ours.**
6. **File-path facets are thin here.** Only 3,784 distinct (session, file) pairs, because
   89% of tool calls are Bash — files get touched by `cat` and `sed`, not by `Read`. The
   honest record of what a session *did* is the Bash command string, not a path list.

### 10.2 The two jobs — confirmed with Yi, 2026-09-15

This tool is used for exactly two things. Both were stated directly; neither is triage,
and **"what's stuck or failing right now" is explicitly not a goal.** Design against
these two and nothing else:

**Review** — reading back what a session actually did. Wants to *find* the session, then
*read* it. Finding is ranked recall: "where's the session where I fixed the WAL checkpoint
thing?" Today finding is **impossible**, because no message text is indexed — and for
`multica` sessions doubly so, since their `first_prompt` is a harness preamble ending in a
UUID, identical across thousands of rows. Reading is **also impossible**: the detail panel
shows metrics, a context plot and an agents table, and *not one line of message content*.

**Token-usage investigation** — why did this session burn what it burned. Wants
attribution: which requests grew the context, and what was in them. Today the context plot
shows exactly *when* context grew and never *what* grew it, which leaves the investigation
one click short of its answer every time.

The two jobs converge on the same missing primitive, and it is not a better search box:
**messages are not in the product at all.** §11 specifies that layer; search, review and
attribution are three views over it. Ranked search (§10.5) still matters, but it is the
*entry point* to review, not the feature — which is why the staging in §10.9 changed.

### 10.3 What I'd want as the person using this

Concretely, the things I would try and expect to work:

- Type `review pr` and match "Review the PR" — **terms AND, not one substring.**
- Type `enrich` and find `enriched_title` — measured: 5 hits exact, 68 with a prefix. The
  last term gets an implicit `*` while typing.
- Type `YIG-2363` and get that issue's sessions, with no thought about hyphens.
- Search `rate limit`, see 47 sessions ranked, each with the sentence that matched — and
  see at a glance that 47 is a useful answer while `review`'s 2,700 is not.
- Click a result and land **at that moment in the session**, not at the top of it.
- Search `cost:>1 last:7d` and get an exhaustive sortable table, not a ranked list.
- Hit ⌘K from anywhere and jump to a session by name.
- Reload the page, or send someone the URL, and still have my query.
- Search inside one session and see the hits as ticks on the timeline that's already there.
- Get told when a query found nothing *in the current date window* but would find things
  outside it — with one click to widen. The date preset silently ANDs with the search
  today, which reads as "no such session" when it means "not this week."

### 10.4 The query language

Principles: bare words always work; syntax is never required; every term is quoted before
it reaches FTS5 (§10.1 fact 5); nothing the user types can produce a SQL error.

```
review pr                 both terms, ranked, prefix on the last while typing
"review pr"               exact phrase
review -draft             negation
review OR audit           explicit disjunction, parenthesable
group:ace cost:>1         facets: filter mode, exhaustive
in:command tsx            restrict prose terms to one stream
last:7d  after:2026-09-01 date window, subsumes the preset tabs
```

Facet vocabulary, all backed by columns that already exist: `group:` `cwd:` `branch:`
`model:` `title:` `id:` `effort:`, `is:live` `is:error` `has:agents` `is:subagent`,
`cost:>N` `ctx:>80%` `turns:>N` `calls:>N`, `after:` `before:` `last:`, and from the
indexed streams `in:prompt|assistant|command`, `tool:Bash`, `cmd:git`.

**The preset tabs write into the box.** `7d` puts `last:7d` in the query. One visible
representation of the filter state, no invisible AND — which is the bug behind §10.3's
last bullet.

### 10.5 The result model

Prose hits are messages; the table lists sessions. Results are therefore **sessions ranked
by their best matching message**, carrying the snippet and the hit count, expandable to the
individual hits, each hit deep-linking to its timestamp in the session.

- **Ranking**: bm25 over prose, boosted when the match is in the title, cwd or first
  prompt, and decayed by age. The boost is what keeps a session *titled* "Review PR …"
  above one that said "review" once in passing — and with 99%-selective words, ranking is
  the only thing standing between the user and a useless answer.
- **Grouping** per session, so one chatty session can't flood the list. Measured at 8 ms.
- **Counts always**: "1,240 messages in 312 sessions" tells the user whether to refine.
- **Two presentations**: facet-only queries render the familiar exhaustive table; queries
  with prose terms render ranked cards with snippets; mixed queries filter, then rank.
  Ranking must never silently drop rows in filter mode — triage depends on completeness.

### 10.6 Search as a lens, not a widget

Once a query is a parsed object rather than a string, the same object can drive
`/api/stats`: "cost over time, for sessions matching `rate limit`". Every chart in the
Overview becomes conditional on the current query. That is the difference between a table
with a filter box and a tool for asking questions about your own usage — and it is the
reason to build the parser properly rather than bolting terms onto a `LIKE`.

The same parser also serves a per-session box in the detail panel, scoped to one session,
rendering hits as ticks on the existing timeline SVG with n/N navigation.

### 10.7 Index schema

```sql
CREATE VIRTUAL TABLE msg_fts USING fts5(
  text,
  session_id UNINDEXED, agent_id UNINDEXED, role UNINDEXED,
  ts UNINDEXED, source_file UNINDEXED,
  tokenize = "unicode61 remove_diacritics 2 tokenchars '-_/.'"
);
```

- `tokenchars` keeps `YIG-2363`, `snake_case` and `src/server/paths.ts` as single tokens.
- Populated inside the indexer's existing per-line loop — it already parses every record,
  so this is not a second pass over 1.9 GB.
- `role` is `user | assistant | command`. Rows: user prompts, assistant text, Bash command
  strings, Agent descriptions. **Never tool results.**
- `source_file` exists so incremental reindex can delete a file's rows and reinsert them,
  which is exactly how the `request` table is already pruned on a changed file. The
  mtime-polling sweep drives it (not chokidar — see HANDOFF, it dies on ~1,900 dirs).
- `INSERT INTO msg_fts(msg_fts) VALUES('optimize')` after a bulk build.
- Config tier `search.index`: `prose` (60 MB) | `prose+commands` (125 MB) | `off`.
  Defaults to `prose`; the sizes are measured (§10.1), so document them in
  `config.example.json` rather than making the user discover them.
- Substring-inside-a-token is impossible with this tokenizer (`heckpoint` finds nothing).
  That is what `LIKE` does today, so **metadata keeps its `LIKE` path** — FTS for prose,
  `LIKE` for cwd/title/id. A `trigram` index over metadata is the upgrade if that ever
  proves too coarse.

### 10.8 Risks

- **The index becomes as sensitive as `~/.claude`.** It will hold the full text of every
  prompt and reply outside the directory it came from. §7 already binds to 127.0.0.1 with
  no auth and no outbound calls; this raises the stakes on all three. `openDb`
  creates the state dir `0700` and keeps the database files `0600`.
- **Ranking is where this feature will be judged**, and it is the part with no obviously
  correct answer. Tune it against real queries on the real corpus, not synthetic ones.

### 10.9 Stages

Reordered 2026-09-15 once the two real jobs were known (§10.2). The message layer (§11)
comes first: it is the prerequisite for both jobs, and the search stages are cheap once it
exists.

- **S0 — the message layer and token attribution (§11).** Serves both jobs directly, and
  is the thing the product is currently missing. Do this first.
- **S1 — the box, done right.** Query parser (terms, phrases, negation, facets over
  existing columns), per-term quoting, prefix-while-typing, presets writing into the box,
  query in the URL, `/` and Esc, match highlighting, honest zero-result state. No new
  tables, so it can land in parallel with S0.
- **S2 — content search.** `msg_fts` over prose, ranked session results with snippets,
  ⌘K palette. Turns "find the session" from impossible into one keystroke, which is the
  front half of review.
- **S3 — within-session.** Per-session search wired to the context plot and timeline;
  Bash commands indexed, `cmd:`/`tool:` facets. The back half of review.
- **S4 — query as lens.** The Overview charts take the same parsed query — "cost over
  time, for sessions matching X". This is token investigation at corpus scale, so it
  ranks higher for Yi than its number suggests.

## 11. The message layer (specified 2026-09-15, built differently, see §13)

§10 set out to design a search box and found a deeper gap: the index stores *metrics about*
messages and, apart from `first_prompt`, **no messages**. Both jobs in §10.2 stop at that
wall — review can't read a session, and token investigation can't see what filled a
context. This section specifies the layer underneath both.

### 11.1 What fills a context window

Measured over the whole corpus, reproducible with `tsx scripts/measure-context-intake.mts`.
Every `tool_result` is attributed to the tool that produced it via `tool_use_id`:

| stream | bytes | share of intake |
|---|---|---|
| tool results | 417.9 MB | — |
| assistant text | 24.3 MB | — |
| user prompts | 9.0 MB | — |

| tool | calls | total | share | avg | worst single result |
|---|---|---|---|---|---|
| Bash | 123,948 | 350.8 MB | **83.9%** | 2.9 KB | 29 KB |
| Read | 6,403 | 53.8 MB | 12.9% | 8.6 KB | **570 KB** (~140k tokens) |
| Agent | 4,276 | 10.2 MB | 2.4% | 2.4 KB | 23 KB |
| everything else | — | 3.1 MB | 0.7% | — | — |

Concentration: 2,757 sessions; the **top 1% hold 20%** of all tool-result bytes; median
session takes in 29 KB, worst 6.4 MB.

What this says:

1. **Context is Bash output.** 84% of everything Claude reads back in this corpus. Not
   prompts (9 MB), not Claude's own prose (24 MB) — command output. An investigation
   feature that doesn't attribute Bash output is not an investigation feature.
2. **`Read` is the tail risk.** 12.9% of the bytes from 5% of the calls, with a single
   570 KB result — one tool call worth roughly 140k tokens, which on a 200k model is most
   of the window gone in one step. These are exactly the events worth surfacing.
3. **The problem is concentrated**, so a per-session view is the right granularity: 1% of
   sessions cause a fifth of the intake, and the median session is unremarkable.
4. §10.1's "tool results have no recall value" stands for *search* and is exactly wrong
   for *attribution*. They are 93% of the bytes and the entire answer to "what burned my
   context". Don't index them for text; **do** account for them.

### 11.2 Store offsets, not text

Transcripts are append-only in every observation so far (§1) — though the indexer already
guards against rewrites, so the message layer must too (§11.5) — and it already streams
every line. So the message layer records *where* each message is, not what it says:

```sql
CREATE TABLE message (
  session_id   TEXT NOT NULL,
  agent_id     TEXT,
  source_file  TEXT NOT NULL,
  byte_offset  INTEGER NOT NULL,   -- seek here, read one line, JSON.parse
  byte_length  INTEGER NOT NULL,
  ts           INTEGER NOT NULL,
  seq          INTEGER NOT NULL,   -- order within the transcript
  role         TEXT NOT NULL,      -- user | assistant | tool_result
  tool_name    TEXT,               -- resolved from tool_use_id, NULL for prose
  text_bytes   INTEGER NOT NULL,   -- the attribution weight
  message_id   TEXT                -- assistant records only; dedupe key (§5)
);
```

~580k rows for this corpus at roughly 40 B each — about 25 MB, against 1.9 GB of
transcripts left on disk where they already are. Reading a message is a seek and one
`JSON.parse`. The FTS table of §10.7 stays separate and holds only prose (32.5 MB → 60 MB),
because search needs tokens and review needs bytes, and those are different jobs.

This also keeps the **read-only, no-duplication** posture: the tool continues to be an
index over `~/.claude`, not a second copy of it.

### 11.3 Attributing real tokens, not estimated ones

Bytes ÷ 4 is fine for the scale in §11.1 and **must not reach the UI** — §5 exists because
the failure mode of this tool is confidently reporting wrong numbers. The real attribution
uses the numbers already in the `request` table:

- Between consecutive requests *i* and *i+1*, `context_tokens` grows by the tokens of
  everything added in the gap: tool results, assistant output, user turns.
- Split that measured delta across the messages in the gap **in proportion to their
  `text_bytes`**. The total is then exact by construction, and only the split within a
  gap is approximate.
- **Compaction breaks the monotonicity** — context drops to a fraction of its previous
  value. A negative delta is a compaction boundary, not an intake of negative tokens:
  attribute nothing, mark the boundary, and start a new accumulation. The context plot
  already makes these visible; the metric must agree with the picture.
- A gap containing exactly one tool result — the common case, given 84% Bash — needs no
  split at all: that delta *is* that tool call's cost, measured.

Pin these in §5 alongside the other metric definitions before any of it is displayed.

### 11.4 What the UI does with it

**Review.** The detail panel gains the transcript it never had: messages in order, lazily
fetched by offset, tool results collapsed to one line with their size (`Bash · 4.2 KB`)
and expandable. The context plot becomes the scrollbar — click a point, land on the
message. This is the feature that makes the tool usable for its most common job.

**Investigation.** Under the context plot, a breakdown of the session's intake by tool and
by individual call, sorted by cost, with the worst offenders named: *"this Read added
138k tokens."* Clicking one jumps to it. Corpus-wide, the same aggregate answers "which
tools cost me the most this week" — and that is the §10.9 S4 lens, which is why S4 matters
more here than its position suggests.

**Search.** Hits are messages, so a result can deep-link to a moment (§10.5) rather than
to a session, and within-session hits become ticks on the timeline (§10.9 S3).

### 11.5 Risks

- **580k rows and a new table mean another `SCHEMA_VERSION` bump**, which
  re-indexes everything once. Titles from outside the transcripts survive it.
- **Offsets rot if a transcript is ever rewritten** rather than appended. §1 observed only
  appends, but the indexer must verify: if a file's size shrank or its prefix hash changed,
  drop and re-scan its messages rather than trusting stored offsets.
- **Rendering a 6.4 MB session must not render 6.4 MB.** Virtualize, and never expand a
  tool result by default.
- **Proportional splitting within a gap is an approximation.** Label it as such where it
  shows, exactly as cost is labeled an estimate (§9, item 3).

---

## 12. Lineage: which session started which *(as built, 2026-12-23)*

Only links that Claude Code recorded are shown. A session with none says its origin is not
recorded. Guessing from folder and time overlap was rejected: parallel sessions in one
folder are normal here, so a guess would often be wrong and look just like a fact.

| Link | Source in the transcript | Stored as |
|---|---|---|
| Session to session | `derived-from` record, `sessions[].id` with `via: "subprocess"` | `parent_session_id` |
| claude.ai project to session | the project named in the recorded system prompt, plus a relay as the first prompt | `project_id`, `project_name`, `coordinator_id` |
| Session to subagent | `subagents/*.meta.json` (§1.2) | `agent` table |

- A project's coordinator runs in the cloud and leaves no transcript here, so the Map draws
  it as a placeholder with dotted links.
- Sessions started through the Agent SDK mostly record neither link. On Yi's machine that
  is about 300 of 366.
- `GET /api/lineage` returns the linked sessions in range together with their ancestors, and
  how many sessions had no link.

---

## 13. The deep index and /next *(as built, 2026-12-23)*

`/next` is a second interface on the same server. It answers from a second database,
`deep.db`, so the first one keeps its schema and its speed, and either can be deleted alone.
Code: `src/server/deep/`, `src/next/`, types in `src/shared/deep.ts`.

### 13.1 Claude Code records what it sends

Since 2.1.300 a transcript holds the requests themselves, which makes §11.3's attribution by
growth unnecessary:

| Record | Holds |
|---|---|
| `api-request-shape` | the system prompt and every tool definition, once per `shapeHash` |
| `api-request-blob` | a message that has no row of its own |
| `api-request` | `base` (an earlier request), how many of its messages to `keep`, and the hashes of the messages added (`tail`) |

A message's hash is the SHA-256 of its role and content as JSON with sorted keys. Messages
built from several rows (the blocks of one reply, results that arrive together) are hashed
joined, and a reply also without its thinking. With that, a call's full message list can be
rebuilt. What cannot be matched is counted as missing and shown as such.

### 13.2 What is exact and what is not

- The tokens of a call are recorded. Their split into layers and parts is **estimated**: the
  total is divided in proportion to characters.
- Without recorded requests the known text is counted from the rows, and the rest is
  attributed to Claude Code's instructions and tools together.
- An image counts as 5,000 characters.

### 13.3 Where the money goes

Each call's cost is `costOf` (§5), divided without a remainder:

| Part | Is |
|---|---|
| Carrying | cache reads |
| New material | input and cache writes, less what is rebuilding |
| Writing | output and web searches |
| Rebuilding | input and cache writes for text the cache had held |

A call rebuilds when the previous context was over 20,000 tokens and less than half of it was
read from the cache. What counts as rebuilt is the part of the previous context that was not
read, and never more than the call sent outside the cache. The cause is the first that applies: compaction (which counts as new
material, since the summary is new), another model, another setup, a pause over an hour, a
pause over five minutes, other. A forked transcript repeats its parent's calls; the first
index decides whose they are, so both versions show the same totals.

The lists of `/next` show, per session, agents included unless noted: cost and what
the session cost without its agents; rebuilding and its part of the cost; compactions of the session itself, with its
peak context; and active time (§5, of the session itself) with the time from first to last activity. On 465 sessions
(2026-12-23) two obvious candidates said almost nothing about the 18 with over 100 calls. The
peak context of 16 of them lay in one of two narrow bands, 207k to 219k or 265k to 268k, where
auto-compaction stops it, and their cache hit rate was 90 to 97%, also for the one that lost the
most to rebuilding. Average context is no better: it was about 205k in most of the largest.

Their drawings share one height scale. A row of normal height is full at the largest of the last
50 automatic compactions that lies within 5% of the median of the latest nine, so a changed limit
moves the scale after five compactions, and an odd one never does. What counts is the context of
the call before the compaction. Measured, that is about 33k below `autoCompactWindow` in
`~/.claude/settings.json`: 217k at 250k, 267k at 300k. The setting, less 33k, is used only with
fewer than three compactions, and without it the largest context of all. A session that went more
than 1% past the scale gets a taller row at the same scale, with a dashed line at normal height. The drawing on the session
page and the column beside it use this scale too, for agents as well: the space above is what is
free, so a small context looks small. Past the scale they shrink to fit and show the dashed line.
A model whose window is smaller than the scale gets a second line at its limit.

What a tool result cost to carry is its tokens at the cache-read price of every later call,
up to the next compaction or the end of the range that is shown.

A session's page tells the same for one session: `/api/next/spend?session=…` takes the calls of the
session and its agents, and `&agent=…` those of one agent. Its models and efforts come from the
first index (`usage` in `/api/sessions/:id`). Sessions it started are listed with their own totals
and are never part of the session's amounts.

### 13.4 How it stays fast

- Only offsets are stored; text is read from the transcript when it is asked for.
- One child process writes, the server reads. A process and not a worker thread, because
  `tsx` cannot load TypeScript in a worker thread on every supported Node. If it ends, it is
  started again, after a longer wait each time, and the pages say so meanwhile.
- A growing file costs only its new bytes while its parser is in memory (20 minutes after the
  last change, at most 64 files). Otherwise it is read again from the start, as is a
  file that was replaced.
- Search scans the files and sends hits as they are found; there is no text index.

Measured on 1,112 transcripts and 2.5 GB: first read 10 s, `deep.db` 39 MB, replay 1–4 ms,
one call's context 1–8 ms, spend under 200 ms, a full-text search 5 ms to the first hit and
about 1 s to the end.

### 13.5 Words, settings and the sidebar

- The metrics are defined once, in `src/next/glossary.ts` (layers, causes and states beside
  their colors), for the tooltips, the Source panels and `/next/guide`.
- `Tip.tsx` is the one tooltip, for any element with `data-tip`. Do not use `title`.
- Nothing that answers the pointer has a transition: a highlight that eases in reads as lag.
  Transitions are for state that changes by a press.
- The sidebar is dragged by its edge (`Edge.tsx`), from the normal width of the style up to half
  the window or what leaves `--page` for the page. Pages fill the window; those of words
  (`CALM` in `App.tsx`) stay narrow and centered.
- Settings live in `localStorage`. So do "Viewed recently" (`next.opened`, ids only) and
  the width of the sidebar (`next.sidebar`).

### 13.6 Styles

- A style is `data-look` on the root (`next.look`, set before the first paint), independent of
  light and dark. `looks.tsx` and the script in `index.html` list them; each has one file in `src/next/looks/`.
- The base tokens are declared on `:root, [data-look]` and each file is an
  `@scope ([data-look="x"]) to ([data-look])`, so the live previews in the settings show their
  own style inside a page that has another.
- A scoped rule wins only at equal specificity: to override a base rule, match its selector.
- `--round` scales the radii and `--aside` is the least width of the sidebar.
- Fonts are bundled in `src/next/fonts/` or already on the computer; nothing comes from the
  internet. Roboto Flex loads only where Material is shown.

### 13.7 The Map as a canvas

- `camera.ts` is the arithmetic of moving and zooming, `Canvas.tsx` the input, the controls
  and the minimap, `layout.ts` the arrangement, `MapView.tsx` what is drawn. The camera lives
  outside React: a movement changes one transform, and the map is not rendered again.
- What is looked at never moves on its own. When a refresh or a list of agents arranges the
  map anew, the selected session, or the one nearest the middle when that is out of sight,
  stays where it is on the screen. The others may move around it.
- Everything stands in one column in the order of the starts, the newest first. Activity and
  cost would be the more telling orders, but both change with every refresh. The horizontal
  axis has one meaning, one step deeper: every root is at the left, and each tree has a shaded
  lane over the full width. Sessions without a tree stand side by side between the lanes; one
  that a project started names it instead of getting a box for it. More than six childless
  sessions of one parent stand in a grid with one line to it. Nothing is folded away.
- The lanes fill the width the page opened with. A window that changes does not arrange the
  map anew.
- The marks at the left (`Time.tsx`) say when each row started, thinned out when they come too
  close, with the day in sight at the top. A day before the range also says when its first row
  was last active, which is why it is there.
- What a box shows follows the zoom (`data-level`): everything, then only the name, then a
  plain box with one name for each family at its right. Names keep their size on the screen
  through `--k`. The boxes and lines never change, so zooming out always keeps the trees.
- A press selects, and a double press opens, so that a press while moving loses nothing. The
  selection is in the address, and the place of the camera is kept for the way back.
- The filters (`filter.ts`) work on what the page already has. A session passes when every list
  that has something chosen has one of its values. Those before a match up to the root stay,
  fainter, because a match without them would lose its tree and its place in time. A folder also
  finds what ran below it. The numbers in a list count what the other filters leave. The filter
  is in the address, and another filter opens the map anew.
- The details stand beside what is selected (`beside` in `camera.ts`), on the side they had
  while it has space, and follow the camera through `onPaint`. They say when a session
  started, because the range picks sessions by their last activity.
