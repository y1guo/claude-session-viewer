# Claude Code Session Viewer — Design Doc

Status: **scoping** (2026-09-01) · Author: drafted with Claude Opus 5
Repo decision: **resolved — new repo** (`y1guo/claude-session-viewer`), see §2.
Scoping answers of 2026-09-01 folded in (§9). Implementation **not** started.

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
  show a dead session as live. (`procStart` exists precisely for this.)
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
| Language | **TypeScript everywhere** | One set of types shared by indexer, API, and UI. Node 24.15 + global `tsx` already here. Node parses the whole corpus in 4.8 s — Python + `orjson` buys nothing. |
| Backend | **Hono** on Node | Tiny, typed, fine for a localhost read-only API. |
| Store | **SQLite** (`better-sqlite3`) | Synchronous, no server, and it turns "stats over a date range grouped by week" into one `GROUP BY`. (`node:sqlite` is a zero-dependency alternative but still experimental; not worth the churn.) |
| Frontend | **Vite + React + TS** | |
| Table | **TanStack Table** | Sorting/filtering/grouping for ~6k rows without hand-rolling. |
| Charts | **Recharts** for standard charts; hand-rolled **SVG** for the timeline | The timeline is a custom Gantt; a chart lib fights you there. Follow the `dataviz` skill for palette/axis conventions at implementation time. |
| Watch | `chokidar` | `fs.watch` on macOS on 1,909 dirs is unreliable; chokidar handles it. |

---

## 4. Architecture

```
  ~/.claude/projects/**.jsonl ─┐
  ~/.claude/sessions/*.json  ──┼─▶  Indexer  ──▶  SQLite (~/.local/state/claude-session-viewer/index.db)
  chokidar watch ──────────────┘   (tail-parse)         │
                                                        ▼
                                   Hono API (127.0.0.1:7788)  ── SSE ──▶  React SPA
```

Single process; the SPA is served as static assets from the same origin. One command
(`npm start`) brings it up; `npx open-cli http://localhost:7788` or a `--open` flag.

### 4.1 The indexer

Transcripts are **append-only**, which is the whole design lever:

- `files` table stores `path, size, mtime, bytes_parsed, last_line_uuid`.
- On scan: `stat` each file. Unchanged → skip. Grew → **seek to `bytes_parsed` and parse
  only the tail**. Shrank or mtime went backwards → treat as rewritten, re-parse whole.
- Cold build: 4.8 s of parsing + SQLite inserts ≈ **10–15 s once**. Incremental refresh
  after a new message: **single-digit ms**.
- Watch events are debounced 250 ms and coalesced per file.
- Version the schema (`PRAGMA user_version`); on a bump, drop and rebuild — it costs 15 s,
  so migrations are never worth writing.
- Never write to `~/.claude`. The DB lives in `~/.local/state/`. This is strictly a reader.

### 4.2 Schema

```sql
-- one row per real API call (deduped by message.id)  ~111k rows today
CREATE TABLE request (
  message_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  agent_id   TEXT,                -- NULL = main session; else subagent
  ts         INTEGER NOT NULL,    -- epoch ms
  model      TEXT,
  input_tokens INTEGER, cache_read INTEGER, cache_creation INTEGER,
  output_tokens INTEGER, thinking_tokens INTEGER,
  context_tokens INTEGER,         -- input + cache_read + cache_creation (denormalized)
  stop_reason TEXT, service_tier TEXT
);
CREATE INDEX request_ts ON request(ts);
CREATE INDEX request_session ON request(session_id, ts);

CREATE TABLE session (
  session_id TEXT PRIMARY KEY,
  file_path TEXT, cwd TEXT, project_group TEXT, git_branch TEXT,
  cc_version TEXT, entrypoint TEXT,           -- cli | sdk-cli
  title TEXT,                                 -- ai-title, else first typed prompt (truncated)
  started_at INTEGER, last_activity_at INTEGER,
  user_turns INTEGER,                         -- typed/slash prompts only
  api_calls INTEGER,
  peak_context INTEGER, final_context INTEGER,
  active_seconds INTEGER,                     -- see §5
  models_json TEXT
);

CREATE TABLE agent (                          -- subagents
  agent_id TEXT PRIMARY KEY,
  session_id TEXT, parent_agent_id TEXT, spawn_depth INTEGER,
  agent_type TEXT, description TEXT, tool_use_id TEXT,
  started_at INTEGER, last_activity_at INTEGER,
  api_calls INTEGER, peak_context INTEGER
);

CREATE TABLE file (path TEXT PRIMARY KEY, size INTEGER, mtime INTEGER, bytes_parsed INTEGER);
```

`session`/`agent` are derived rollups — cheap to recompute from `request` after each
incremental parse, so no risk of drift.

Live status is **not** stored: `sessions/*.json` + `kill -0` is read on request. It is
microseconds and always fresh.

### 4.3 Project grouping (this matters more than it sounds)

6,106 sessions in one flat list is unusable, and 98% of them are `multica` task workdirs
whose directory names are UUID soup. Grouping is what makes the table readable — and
since `multica` sessions are in scope (§1.6), it has to *work* for them rather than hide
them.

**The default must work for someone who has never edited a config**, so grouping is
derived automatically:

1. Walk up from `cwd` to the nearest directory containing `.git`; the group is that
   directory's name, prefixed by its parent (`HeyRevia/ace`, `y1guo/coding-agent-configs`).
2. No git root → the group is the last two path segments.
3. Identical labels from different roots are disambiguated by their parent path.

This alone gives a usable table on any machine with zero configuration. Users who want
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
      "titleFrom": "$.title",                            // JSONPath into the command's stdout
      "timeoutMs": 5000
    }
  ]
}
```

Rules the implementation must hold to:

- **Disabled by default.** A fresh install runs zero subprocesses and makes zero network
  calls. Enabling one is a deliberate edit by the user, who thereby accepts that the
  named command may reach the network (§7).
- **Absent binary is not an error.** If the command is missing, times out, or exits
  non-zero, the enricher is skipped and the title falls back down the §5 ladder. It must
  never block indexing, and it must never fail a page load.
- **Cached in SQLite**, keyed by the extracted id, with the resolved title stored on the
  session row. Resolve once, not per render.
- **Out of band.** Enrichment runs after the index pass, not inside it, so a slow or
  hanging CLI cannot delay the table.
- **Generic.** `multica` is simply the first config entry, shipped in
  `config.example.json` and disabled. Anyone can point the same three fields at Jira,
  Linear, or a shell script.

### 4.5 API

| Endpoint | Purpose |
|---|---|
| `GET /api/sessions?from&to&group&status&sort&q&limit&cursor` | table rows, server-sorted/filtered |
| `GET /api/sessions/:id` | one session + its agent tree + per-request series |
| `GET /api/timeline?from&to&group` | bars for the Gantt (sessions + nested agents) |
| `GET /api/stats?from&to&bucket=hour\|day\|week\|month&group&by=model\|group` | bucketed aggregates |
| `GET /api/live` | current `sessions/*.json` ∩ live pids |
| `GET /api/events` (SSE) | `{type:"reindexed", sessionIds:[…]}` push |

All filter state lives in the URL query string so views are linkable and refresh-safe.

---

## 5. Metric definitions

Ambiguity here is the main way this kind of tool ends up lying to you, so they're pinned:

- **Start** = `min(timestamp)` across the transcript, **not** file birth time (`--resume`
  appends to the same file, and a resumed session's file ctime is meaningless).
- **Last updated** = `max(timestamp)`.
- **Wall duration** = last − start. Meaningless for a session you left open overnight,
  so also:
- **Active time** = sum of inter-message gaps **≤ 5 min** (configurable). This is the
  number that answers "how long did I actually spend."
- **User turns** = `user` records with **`promptSource` present** — observed values are
  `typed` (interactive), `slash`, and **`sdk`** (Multica and other SDK sessions). Records
  *without* `promptSource` are tool results and must not be counted: across 200 recent
  sessions the split was 5,991 without / 399 `sdk` / 12 `typed`. **Filtering to
  `typed` only would report 0 turns for every `multica` session** — the single easiest
  way to make this tool silently wrong.
- **Title** — first hit in this ladder. Rungs 2 and 3 are driven by user config, so the
  core carries no knowledge of any particular workflow (see §1.6, §4.4):
  1. `ai-title` record, if any (interactive sessions only).
  2. **Enricher result**, if an enabled enricher matched and resolved one (§4.4).
  3. First `promptSource` prompt, with configured `boilerplatePatterns` stripped; if a
     configured `extract` pattern matches, use its capture (e.g. `issue 01a05f07`).
  4. `pr-link` record → `{prRepository}#{prNumber}`.
  5. Last meaningful path segment of `cwd` (the task/workdir id).
  6. Short session ID.

  Rungs 1, 4, 5 and 6 work with no configuration at all. A user with no config file gets
  a sensible title for every session; a user with one gets a better title for the
  families they care about.
- **API calls** = distinct `message.id`.
- **Context tokens** (per call) = `input + cache_read + cache_creation`.
  - **Peak context** = max over the session's calls. This is "how close did I get to
    the wall" — the number you actually asked for.
  - **Final context** = last call's value.
  - **Context %** = peak ÷ model limit, from the config table (the transcript records
    `claude-opus-5`, never the `[1m]` suffix, so the limit cannot be inferred reliably —
    hence the config override).
- **Token spend** = `output` + `input` + `cache_creation` + `cache_read`, reported as
  four separate series, never one summed number (they differ ~10× in cost).
- **Rollup vs own**: every session shows `own` (main transcript) and `with subagents`
  (+ all descendants), clearly labeled.

**Cost in $ is deliberately out of scope for v1.** It needs a hand-maintained price
table, per-model cache multipliers, and it's wrong the day pricing changes — and on a
subscription it doesn't reflect anything you're billed. Revisit as v2 behind a config
flag if you want it.

---

## 6. UI

### 6.1 Table (default view)

Columns: status dot · title · project group · cwd/branch · started · last activity ·
active time · user turns · API calls · peak context (bar + %) · output tokens ·
models · subagent count (expand). Sortable, multi-filter, sticky header, virtualized.
Row expands to the subagent tree (`agentType`, description, own tokens, duration).
Default sort: last activity desc, live sessions pinned to the top.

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
or delete action, multi-machine aggregation, auth, **dollar-cost estimation** (decided
2026-09-01), and **archiving** — the index mirrors the filesystem, so a session whose
JSONL you delete disappears from the viewer too (decided 2026-09-01; the indexer prunes
rows for files that vanish).

---

## 7. Security & operational notes

- Bind **127.0.0.1 only**. No auth, so it must never listen on `0.0.0.0`.
- Read-only on `~/.claude`; opened `O_RDONLY`, DB written elsewhere.
- **No telemetry, ever.** Session titles and prompt-derived fallbacks are your own
  prompt text and never leave the machine.
- **Zero outbound network calls in the default configuration.** The only escape hatch is
  an enricher (§4.4), which is disabled by default and runs a command the user chose and
  wrote down themselves. Enabling one is informed consent that *that* command may reach
  the network; the viewer itself still opens no sockets outbound. Enricher subprocesses
  get a timeout, their failures are swallowed, and their arguments are built from regex
  captures — never by interpolating raw transcript text into a shell (**no shell: spawn
  argv directly**).
- Optional `launchd` plist (in the viewer repo) for keep-alive on login; without it,
  `npm start` on demand is fine — cold index is ~15 s.

---

## 8. Plan

**M1 — Indexer + table (the 80%).** Walker, tail-parser, dedupe, SQLite, sessions/agents
rollup, liveness, `/api/sessions`, React table with sort/filter/expand.
*Done when*: **all 6,106 sessions** (multica included) are listed with correct turns,
peak context, group labels, and live status — with a non-degenerate title for the
multica ones.

**M2 — Watch + live dashboard.** chokidar → incremental reindex → SSE → table updates
without reload; busy/idle dot in the table **and** the standalone `/live` view (§6.2).

**M3 — Stats.** `/api/stats` with bucketing, the four panels + scoreboard.

**M4 — Timeline.** SVG Gantt with nested subagents, brush, detail panel.

**M5 — Polish & portability.** Config loading + group rules, `config.example.json`,
presets, keyboard nav, README, launchd plist. Verify a **zero-config** run produces
sensible groups and titles on a machine that is not Yi's — no hardcoded paths anywhere in
the shipped defaults.

**M6 — Enrichers (optional).** The §4.4 contract plus the multica entry in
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
3. **Dollar cost** — out of scope for v1 (§6.5).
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

- **Group collapse density.** Any group with thousands of rows needs a default collapse
  (per-day? per-workspace?). Best decided once the table is real and Yi can see which
  grouping he actually reaches for. **Defer to M1 review.**
