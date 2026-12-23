# claude-session-viewer

A localhost web app for inspecting your Claude Code sessions: every session in a sortable
table, subagent hierarchy, live busy/idle status, and token / context-window numbers you
can trust.

Reads `~/.claude/` and the Claude desktop app's session titles **read-only**. Local-only: no telemetry, and no outbound network calls
in the default configuration.

## Quick start

```bash
npm install
npm start          # builds the UI, indexes, serves http://127.0.0.1:7788
```

The first index reads every transcript (~35s for a 1.4 GB history); after that it only
reads the bytes appended since the last pass, so refreshes are milliseconds. No config
file is needed — project groups and session titles are derived from the transcripts
and, if it is installed, the Claude desktop app.

For development, `npm run dev` runs the API and a Vite dev server with hot reload.

## Run it always (macOS LaunchAgent)

To have the viewer start at login and stay up, install it as a LaunchAgent:

```sh
./launchd/install.sh              # npm ci, build the UI, generate + load the plist
./launchd/install.sh --dry-run    # just print the plist; change nothing
```

The plist is **generated at install time** and never committed, since it holds
machine-specific paths. It runs `launchd/run.sh`, which finds `node` each time it starts
(nvm's `default` alias if nvm is installed, otherwise `node` on `PATH`), so a patch or
minor Node upgrade that removes the old version doesn't break the agent. The installer
builds dependencies with that same `node`, whatever your shell has active. If you switch
the nvm default to a different Node **major**, re-run the installer:
`better-sqlite3` is a native module built for one major version. `KeepAlive` is on, so
launchd restarts the process if it ever dies (throttled to once per 30s).

**After updating the repo, re-run the installer** — a `git pull` changes both the server
and the built UI, and only `install.sh` rebuilds the UI:

```sh
git pull && ./launchd/install.sh
```

To restart without rebuilding (for example after editing your config — though config is
re-read automatically, so this is rarely needed):

```sh
launchctl kickstart -k gui/$(id -u)/com.y1guo.claude-session-viewer
```

Check on it:

```sh
launchctl print gui/$(id -u)/com.y1guo.claude-session-viewer | grep -E 'state|pid'
tail -f ~/Library/Logs/claude-session-viewer/launchd.out.log
```

Remove it:

```sh
./launchd/uninstall.sh    # unloads and deletes the plist; logs and index are kept
```

Re-running `install.sh` while it's already loaded is safe — it boots the old agent out
first. Note the LaunchAgent and a manual `npm start` both bind port 7788, so stop one
before starting the other.

Logs go to `~/Library/Logs/claude-session-viewer/`. They only carry lifecycle lines
(index timings, enrichment counts, skipped files) so they stay small; there's an optional
`newsyslog` snippet in `launchd/` if you want a hard cap anyway.

## What it shows

Four views on the same index:

- **Map** — which session started which, drawn left to right: project, session, the
  sessions it launched, and its subagents. Only links that Claude Code or a parent source recorded are drawn.
- **Timeline** — every session in the range, grouped by folder, with
  subagents drawn on a rail beneath their parent. Concurrent sessions stack, so you can
  see at a glance how much was running at once. Click any bar for the detail panel.
- **Insights** — estimated cost, KPI tiles, tokens over time, a day×hour activity heatmap,
  the distribution of peak context, and by-folder / by-model breakdowns. Range presets,
  an hour/day/week/month bucket selector, and a folder filter scope every panel.
- **Sessions** — the list described below.

Press `⌘K` or `/` to jump to a session or folder. The view, range, folder, filter, sort
and open session are in the URL, so a link or a reload brings them back.

Every view holds still while you read. A dot on the refresh button says there is something
new; refresh by hand, or pick every 5s, 15s, 30s or 1m.

### Sessions

- **List** — grouped by day with open sessions first. Sessions launched by another session
  sit under it, and repeats with the same name fold into one row. Shows active time, peak
  context, estimated cost and last activity; filter by folder, time range and free text.
- **Detail panel** — where the session came from and what it started; own vs. with-subagents totals (calls and cost); spend by model, split
  main vs. subagents; a per-request context-growth plot that makes context bloat visible
  (hover for each request's context, change, output and model), with red ticks where Claude
  Code showed an API error such as a session limit or expired login; and a table of the main
  agent (pinned first) and every subagent with its model, thinking effort, calls, context,
  output and estimated cost; subagents sort within their parent, newest first by default.
- **Live status** — `busy` / `idle` for interactive sessions, `running` for SDK ones,
  read from Claude Code's own live-session registry and validated against the OS process
  table, so a stale file or a recycled PID never shows a dead session as live.

## How the numbers are defined

These are easy to get subtly wrong, so they are pinned (see `docs/design.md` §5):

- **API calls** — distinct `message.id`. Claude Code writes one line per content block,
  each repeating the full usage object, so counting lines roughly doubles every total.
  `<synthetic>` records (errors and placeholders Claude Code writes itself, with no usage)
  are not calls.
- **Context tokens** — `input + cache_read + cache_creation`, i.e. what a request
  occupied in the window. **Peak context** is the maximum across the session, and its
  percentage is measured against the window of the model that produced that peak — not
  whichever model happens to be listed first.
- **Token spend** — kept and served as four separate series (input, cache-read,
  cache-creation, output), never summed into one number; they differ ~10× in cost. Insights
  charts all four.
- **User turns** — `user` records that carry a `promptSource` (`typed`, `slash`, or
  `sdk`). Records without one are tool results.
- **Active time** — the sum of gaps between records shorter than `activeGapSeconds`
  (default 5 min), so a session left open overnight doesn't read as an all-nighter.
- **Own vs. rollup** — subagent transcripts live in separate files and never appear in
  the parent, so both totals are shown and labelled.
- **Estimated cost** — priced **per request** at that request's model (a session that ran
  Fable, Opus, Sonnet and Haiku is priced as all four), with cache writes at 1.25× input for
  the 5-minute TTL and 2× for 1-hour, cache reads at 0.1× (0.025× on Fable 5.1), fast-mode
  rates where the model has them, the 1.1× US-inference premium, and $0.01 per web search.
  Shown per session as the **rollup**: the session plus every subagent it spawned; the
  detail panel breaks it down per agent and per model. A model with no
  known price contributes nothing rather than a guess. **On a subscription this is not your
  bill** — it answers "what would this traffic have cost on the API", which is a fair way to
  compare sessions. `showCost: false` hides it everywhere.

## Configuration (optional)

Copy `config.example.json` to `~/.config/claude-session-viewer/config.json`. Everything
in it is optional:

- `modelContextLimits` — used for the peak-context %. Windows for the current models are
  built in, so this is only needed if you run a variant with a different window.
- `groups` — override the automatic project grouping with regex rules.
- `titleExtractors` — pull a title out of the first prompt with a regex.
- `modelPricing` — override the built-in price table: `{ "input": 5, "output": 25 }` in USD
  per million tokens, plus optional `cacheReadMultiplier` (default 0.1) and
  `fast: { "input", "output" }` for fast-mode rates. An override merges into the built-in
  entry, so fields you leave out keep their shipped values. An unknown model simply contributes no
  cost rather than being guessed at.
- `showCost` — set `false` to hide cost estimates entirely.
- `enrichers` — **disabled by default.** Resolve an id found in the first prompt into a
  human title by running a command you nominate. See below.
- `parentSources` — **disabled by default.** Ask the tool that runs your sessions which
  session started which. See below.

### Automatic grouping and titles

With no configuration, a session is grouped by the deepest meaningful segment of its
`cwd` — skipping container directories (`workdir`, `src`, …) and opaque generated ids —
so a repo lands in the same group whether it was a permanent checkout or a throwaway
agent workspace.

Titles come from the first available of: the name you gave the session, the title
the Claude desktop app shows, an enricher result, the session's own generated title, the
message that began the session (unwrapped if another agent relayed it), a linked PR, the working directory, the session id. Prompt lines
that open *many different sessions* are detected as boilerplate and skipped
automatically, which keeps fleets of automated sessions from all sharing one useless
title. That detection is learned from your data — nothing about any particular tool is
hardcoded.

### Enrichers

An enricher extracts an id from a session's first prompt and asks an external command to
turn it into a title:

```json
{
  "name": "my-tracker",
  "enabled": true,
  "when": { "cwdMatches": "agent_workspaces" },
  "extract": "Your assigned issue ID is: (?<issueId>[0-9a-f-]{36})",
  "command": ["my-cli", "issue", "get", "{issueId}", "--output", "json"],
  "titleFrom": "title",
  "prefixFrom": "identifier"
}
```

Enabling one means that command runs on your machine and may reach the network — only an
enricher or a parent source can. A missing binary, a timeout, or a non-zero exit is
a skipped enrichment, never an error. Commands are spawned as argv with no shell, and
arguments come only from regex captures, never from raw transcript text. Results are
cached per id.

### Parent sources

Claude Code does not always record which session started another, mostly for sessions
started through the Agent SDK. If the tool that starts them knows, name a command that
prints its runs as a JSON array, and which fields to read:

```json
{
  "name": "my-runner",
  "enabled": true,
  "command": ["~/bin/my-runner", "runs", "--json"],
  "env": { "MY_RUNNER_HOME": "~/.my-runner" },
  "where": { "runtime": "claude" },
  "sessionFrom": "sessionId",
  "parentFrom": "startedBySession",
  "timeFrom": "createdAt"
}
```

`timeFrom` is needed because several runs can continue one session, and only the earliest
one started it, so the list must go back to that run. The command runs once a minute. If it fails, the reason is logged once and
the links it gave before stay. A parent that the transcript names always wins.
`config.example.json` has an entry for Mecha.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Build the UI and serve on 127.0.0.1:7788 |
| `npm run dev` | API + Vite dev server with hot reload |
| `npm test` | Test suite |
| `npm run typecheck` | Type-check server and web |
| `npm run index` | One-shot index pass (useful for timing) |
| `npm run regroup` | Re-apply group rules after editing config, without re-indexing |
| `npm run verify` | Spot-check the index against fixtures measured on the author's machine (skips cleanly elsewhere) |
| `./launchd/install.sh` | Install/refresh the macOS LaunchAgent (also the "after `git pull`" command) |
| `./launchd/uninstall.sh` | Unload and remove the LaunchAgent |

## Notes

- The index lives in `~/.local/state/claude-session-viewer/index.db`. Deleting it is
  safe; it rebuilds from the transcripts and the desktop app's titles.
- The index mirrors the filesystem: if you delete a transcript, it leaves the viewer too.
- It binds `127.0.0.1` only and rejects requests whose `Host` header isn't loopback, so a
  web page can't reach it by DNS rebinding. There is no auth and it serves your own prompt
  text — do not put it on `0.0.0.0`.

## Status

Working: the indexer and Sessions list, live status, the Map, the Timeline, Insights with
cost estimation, and the optional enrichers. A separate `/live` dashboard is still open; see
`docs/design.md` §8.

## Docs

- [`docs/design.md`](docs/design.md) — design, measured facts about the on-disk format,
  and the reasoning behind each metric definition.
- [`docs/HANDOFF.md`](docs/HANDOFF.md) — findings, traps, and verification fixtures.
