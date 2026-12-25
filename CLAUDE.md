# claude-session-viewer

A localhost web service that indexes `~/.claude/` and shows every Claude Code session:
table, subagent hierarchy, live status, timeline, and token/context stats.

## Read these first

- [`docs/HANDOFF.md`](docs/HANDOFF.md) — current phase, verified findings, fixtures.
- [`docs/design.md`](docs/design.md) — the design. §1 is measured facts about the
  on-disk format, §5 pins the metric definitions.

## Status: built and in daily use

One server, two interfaces. `/next` (`src/next`) is the newer one, where new work goes;
`docs/design.md` §13 describes it and its own index. `/` (`src/web`) is the classic one and
stays until Yi decides otherwise. §8 lists what is open.

## Merging

- **Yi asked for the feature or fix:** merge your own PR once the type check, the tests and
  any pre-commit hooks pass, `self-check-changes` has nothing left open, and you are
  confident in it. Then tell Yi what changed.
- **It was your own idea:** open the PR and ask Yi to review it. Do not merge it yourself.

## Non-negotiables

- **Read-only on `~/.claude`.** The index DB lives in
  `~/.local/state/claude-session-viewer/`. Never write into `~/.claude`.
- **Bind `127.0.0.1` only.** No auth exists; this serves your own prompt text.
- **No outbound network calls, no telemetry.**
- **Dedupe assistant records on `message.id`** before any token arithmetic. They are
  written once per content block, each repeating the full `usage` object — summing per
  line inflates every number ~2×.
- **Use the metric definitions in `docs/design.md` §5 verbatim.** Do not invent
  variants; the failure mode of this tool is confidently reporting wrong numbers.
- **This ships to other users.** No hardcoded paths, no `multica` branch in core code,
  zero-config must produce a usable table. Workflow-specific behavior goes in
  `config.example.json`. External tools are optional enrichers that fail silently when
  absent. Get another app's data only when necessary, and through its official interface (e.g.
  the `claude`, `codex` or `multica` CLI, or an HTTP API). Read its files, logs, config or
  database directly only when no official interface provides the data, and never write to them.
- **`multica` sessions are first-class**, not noise — they are 98% of the corpus and
  real usage to monitor. Count `sdk` prompts as user turns, as well as `typed` and
  `slash`; filtering to `typed` reports 0 turns for all of them. Automatic messages are
  not turns (`docs/design.md` §5).
  See `docs/HANDOFF.md` § "The multica problem".

## Stack

TypeScript end to end. Node 26 (`.nvmrc`) + Hono, SQLite via `better-sqlite3`, Vite + React.
Lists, charts and the timeline are hand-rolled, with no table or chart library. Changes are
found by polling; do not add a recursive file watcher (see the traps in `docs/HANDOFF.md`).
No `bun` on this machine. `tsx` needs `.mts` for top-level `await`.
