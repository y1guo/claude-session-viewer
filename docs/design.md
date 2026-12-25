# Claude Code Session Viewer — Design Doc

Drafted 2026-09-01, before the first line of code, and kept up to date since. Sections marked
*(as built)* were revised where measurement contradicted the plan; those marked dropped or
replaced say what came instead. §1 to §9 cover the index and the classic interface at `/`,
§12 the links between sessions, §13 the interface at `/next`.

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
optional enricher plugin* (§4.4), never as branching inside the indexer. The core sees a
boilerplate-stripping regex and a title-extraction pattern; it does not know what
Multica is. The `multica` CLI is not required.

---

## 2. Which repo? — **new repo** (decided)

Decided 2026-09-01, against putting it in Yi's `coding-agent-configs`. That repo is
declarative: prompts, settings and hooks that are symlinked into `~/.claude/`. An app with a
dependency tree, a build and tests of its own would outweigh it. The viewer reads nothing from
it, and a separate repo can be public without auditing personal prompts.

---

## 3. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript everywhere** | One set of types shared by indexer, API, and UI. Runs on Node 26 (`.nvmrc`). Node parses the whole corpus in 4.8 s — Python + `orjson` buys nothing. |
| Backend | **Hono** on Node | Tiny, typed, fine for a localhost read-only API. |
| Store | **SQLite** (`better-sqlite3`) | Synchronous, no server, and it turns "stats over a date range grouped by week" into one `GROUP BY`. (`node:sqlite` is a zero-dependency alternative but still experimental; not worth the churn.) |
| Frontend | **Vite + React + TS** | |
| Table | **hand-rolled** *(as built)* | Sorting, filtering and paging are all server-side, so a table library had nothing left to do. TanStack Table was planned and dropped as unused weight. |
| Charts | hand-rolled **SVG** *(as built)* | A handful of chart forms, each with its own axis and hover rules, was less code than bending a library to them. |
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
(`npm start`) brings it up.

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

### 4.2 Schema *(as built)*

`src/server/db.ts` is the schema, with a comment on every column that needs one:

| Table | Holds |
|---|---|
| `file` | each transcript and how far it was parsed |
| `request` | one row per API call, by `message.id`, with its tokens and cost |
| `turn` | one row per counted prompt, so a replayed one counts once |
| `api_error` | errors Claude Code showed in place of a response; not calls |
| `session`, `agent` | one row each: titles, links, times and totals |
| `boilerplate` | first lines that recur across sessions, skipped in titles (§5) |
| `meta` | the time of the last pass and the fingerprint of the price table |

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
derived automatically *(as built)*:

The label is **the deepest path segment that actually names something** — skipping
container directories (`workdir`, `src`, `checkout`, …) and opaque generated ids (any
segment containing a run of 8+ hex characters, which catches uuids, `task-00309d4b6083`
and `yig-1965-cbcebe39c7f9` alike, while leaving `patient360` and `coding-agent-configs`
alone).

A single segment rather than `parent/child` is the point: a repo lands in the *same*
group whether it ran in a permanent checkout at `~/GitHub/Org/repo` or in a throwaway
workspace at `.../<task-id>/workdir/repo`. Measured on the real corpus this took the label
count from **1,804 (useless) to 34**, where the nearest `.git` root would have split the two
apart.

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

Rules are tried in order; the auto-derivation is the fallback. `config.example.json` ships a
rule for `org/repo`, and none is a shipped default — no user's paths are baked into the
product. (Note the multica pattern is anchored on the workspace directory shape, not on
`/Users/yiguo`, so it works for any Multica user who copies it.)

Config lives at `~/.config/claude-session-viewer/config.json` and is optional. Groups
are a first-class filter dimension across table, timeline, and stats. No group is hidden by
default; what keeps a large one readable is that repeats with the same name fold into one
row (§6.1).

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
  never block indexing, and it must never fail a page load. The log says so once for each
  pass, with the first reason, such as the exit code and what the command wrote.
- **Cached in SQLite**, keyed by the extracted id, with the resolved title stored on the
  session row. Resolve once, not per render. **Failures are recorded too** (an attempt
  timestamp, retried after 24 h) — otherwise an enabled enricher whose binary is missing
  re-spawns hundreds of processes on every pass, forever. When nothing in a pass could be
  resolved, an id that resolved before is looked up once more. If that fails too, or there is
  none, the command itself is taken to be failing and the retry comes after an hour, so titles
  come back soon after someone logs in again. Until then the Settings page of `/next` says so.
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
| `GET /api/sessions?from&to&group&sort&dir&q&live&limit&offset` | table rows, server-sorted/filtered; `live=1` keeps only sessions with a running process |
| `GET /api/sessions/:id` | one session + its agent tree + model / effort / calls / cost per agent + per-request series + API errors |
| `GET /api/timeline?from&to&group` | bars for the Gantt (sessions + nested agents) |
| `GET /api/stats?from&to&bucket=hour\|day\|week\|month&group` | bucketed aggregates |
| `GET /api/lineage?from&group&unlinked` | sessions joined by a recorded link, plus a count of those without one, or with `unlinked` those too (§12) |
| `GET /api/lookups` | the enrichers whose command itself seems to be failing (§4.4) |
| `GET /api/config` | what the pages need of the config, and the list of groups |
| `GET /api/status` | index size and the last pass, for checking by hand; the UI does not use it |
| `GET /api/live` | current `sessions/*.json` ∩ live pids, also only for checking by hand |
| `GET /api/events` (SSE) | named event `reindexed` with `{scope, parsed, ms}`; the client marks that there is something new and refetches when the reader refreshes (§6.1) |
| `GET /api/next/…` | answers for `/next` from the deep index (§13), in `src/server/deep/routes.ts` |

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
     skipped (`boilerplate` table). Lines that differ only in an id count as the same line. A configured `extract` pattern wins if one matches. A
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

### 6.2 Live dashboard *(dropped 2026-12-25)*

A separate `/live` page with large cards for the open sessions was planned here. **Now** in
`/next` (§13) does that job, and the classic list pins the open sessions first.

### 6.3 Timeline *(as built)*

Horizontal Gantt, one swimlane per project group, one bar per session, subagents on a rail
under their parent at their real start and finish times. Click a bar for the inspector. This
is where the shape of your day shows up — parallel sessions, subagent fan-out, long-idle
sessions — in a way the table cannot. §8 (M4) has the details worth keeping.

### 6.4 Insights *(as built)*

A range (24h / 7d / 30d / all) and a bucket (hour / day / week / month) apply to every panel,
as does the folder filter: estimated cost and totals, context re-read and new tokens over
time, a day × hour heatmap ("when do I actually work"), the distribution of peak context, and
tables by folder and by model.

### 6.5 Non-goals

Any write or delete action, multi-machine aggregation, auth, and **archiving** — the index
mirrors the filesystem, so a session whose JSONL you delete disappears from the viewer too
(decided 2026-09-01; the indexer prunes rows for files that vanish). Reading and searching
transcripts was a non-goal at first and is now a core part of `/next` (§13).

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
  `npm start` on demand is fine — a cold index takes ~35 s.

---

## 8. Plan

**M1 — Indexer + table (the 80%).** Walker, tail-parser, dedupe, SQLite, sessions/agents
rollup, liveness, `/api/sessions`, React table with sort/filter/expand.
*Done when*: **every session** (multica included) is listed with correct turns, peak
context, group labels, and live status — with a non-degenerate title for the multica
ones. Note the corpus is ~1,980 *sessions* across ~6,200 transcript **files**; the
difference is ~4,230 subagent transcripts. **Done.**

**M2 — Live sessions.** *(Done.)* Polling, SSE, the busy/idle dot, open sessions pinned first,
and **Now** in `/next`. The separate `/live` page was dropped (§6.2).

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

**M5 — Polish & portability.** *(Done.)* Config loading and group rules, `config.example.json`,
range presets, README, launchd plist. A run without a config was checked on 2026-12-25, on Yi's Mac but
with an empty home folder, no `claude` on `PATH` and only a port set: an empty `~/.claude`
gave an empty list, and 342 invented transcripts gave 65 sessions in sensible groups, none
titled by its id alone. Every page of both interfaces opened. It has not been run on a second computer.

**M6 — Enrichers (optional).** *(Done.)* The §4.4 contract plus the multica entry in
`config.example.json`, disabled.

---

## 9. Scoping decisions (2026-09-01)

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
4. **Live sessions** — pinned first in the list, and **Now** in `/next`. The separate
   dashboard that was decided here first was dropped on 2026-12-25 (§6.2).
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

---

## 10. Search *(specified 2026-09-15, settled 2026-12-25)*

The classic list filters on titles, prompts, folder and id with `LIKE '%q%'`. The plan was a query
language, a text index and four stages. What became of them:

| Stage | Outcome |
|---|---|
| The message layer | Built differently: §13 |
| Search through all transcripts | Built in `/next`: `⌘K` finds the text of any record and opens the session at it |
| Search inside one session | Built in `/next`: the search of **Records** |
| Typed filters such as `cost:>1 last:7d` | Dropped: the lists have filters and sorting to click |
| Charts that follow a search | Dropped with the typed filters |

### 10.1 What the corpus contained

Measured 2026-09-15 on 6,946 transcripts, 1.9 GB:

| | records | bytes |
|---|---|---|
| user prompts (`promptSource` present) | 4,327 | 8.6 MB |
| assistant prose | 26,566 | 24.0 MB |
| thinking blocks | 70,643 | **0 B: the text is stripped on disk**, only `signature` survives |
| `tool_use` inputs | 137,413 | 45.1 MB (Bash is 122,091 of them) |
| tool results | 143,553 | 438.3 MB |

What still matters of it:

- **Thinking text is not on disk**, so nothing can search Claude's reasoning.
- **A common word matches 99% of sessions** (`review`: 2,700 of 2,728), so a search over the
  text needs an order, not only a filter.
- **File paths say little about what a session did**: 89% of tool calls are Bash. Its command
  strings are the honest record.
- **A text index was affordable but is not needed.** SQLite's FTS5 over the prose took 60 MB
  and 6 s to build. Scanning the files finds the first hit in 5 ms (§13.4) and keeps no second copy
  of the prompts. If one is ever added: FTS5 takes a query language, not a string, and
  `YIG-2363`, `100%` or `c++` throw unless every term is quoted.

### 10.2 The two jobs *(confirmed with Yi, 2026-09-15)*

- **Review**: find a session, then read what it did.
- **Token-usage investigation**: which requests grew the context, and what was in them.

"What is stuck or failing right now" was explicitly not a goal then.

## 11. What fills a context window *(measured 2026-09-15)*

This section specified a layer that stores where each message is, not what it says, and
divides the measured growth of the context among the messages in between. `/next` does the
first and has a better source for the second: Claude Code now records the requests themselves
(§13.1). What remains here is the measurement behind it, over 2,757 sessions. Every
`tool_result` is attributed to the tool that produced it via `tool_use_id`:

| tool | calls | total | share | avg | worst single result |
|---|---|---|---|---|---|
| Bash | 123,948 | 350.8 MB | **83.9%** | 2.9 KB | 29 KB |
| Read | 6,403 | 53.8 MB | 12.9% | 8.6 KB | **570 KB** (~140k tokens) |
| Agent | 4,276 | 10.2 MB | 2.4% | 2.4 KB | 23 KB |
| everything else | — | 3.1 MB | 0.7% | — | — |

Assistant text was 24.3 MB and user prompts 9.0 MB beside those 417.9 MB of results.

- **Context is Bash output**, so an investigation has to attribute it.
- **`Read` is the tail risk**: one result can take most of a 200k window in a single step.
- **It is concentrated**: 1% of sessions hold 20% of all tool-result bytes, and the median
  session takes in 29 KB (the worst 6.4 MB). A view per session is the right granularity.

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
  how many sessions had no link. With `unlinked` it returns those as well.

---

## 13. The deep index and /next *(as built, 2026-12-23)*

`/next` is a second interface on the same server. It answers from a second database,
`deep.db`, so the first one keeps its schema and its speed, and either can be deleted alone.
Code: `src/server/deep/`, `src/next/`, types in `src/shared/deep.ts`.

### 13.1 Claude Code records what it sends

Since 2.1.300 a transcript holds the requests themselves, so what filled a context
can be read instead of derived from its growth:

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
- Sessions without a recorded link are left out unless the switch "Show unlinked sessions" is
  on. It is off at first, because most sessions have no link and would hide the trees.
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
