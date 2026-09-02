# claude-session-viewer

A localhost web service that indexes `~/.claude/` and shows every Claude Code session:
table, subagent hierarchy, live status, timeline, and token/context stats.

## Read these first

- [`docs/HANDOFF.md`](docs/HANDOFF.md) — current phase, verified findings, fixtures.
- [`docs/design.md`](docs/design.md) — the design. §1 is measured facts about the
  on-disk format, §5 pins the metric definitions.

## Status: scoping closed — do not implement until Yi says go

Scoping answers are recorded in `docs/design.md` §9. M1 is fully specified in §8.
Two follow-ups are deliberately deferred until after M1 (multica issue titles, multica
group collapse) — do not pre-solve them.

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
  `config.example.json`. External tools (e.g. the `multica` CLI) are optional enrichers
  that fail silently when absent.
- **`multica` sessions are first-class**, not noise — they are 98% of the corpus and
  real usage to monitor. Count user turns by `promptSource` being *present*
  (`typed` | `slash` | `sdk`); filtering to `typed` reports 0 turns for all of them.
  See `docs/HANDOFF.md` § "The multica problem".

## Stack

TypeScript end to end. Node 24 + Hono, SQLite via `better-sqlite3`, Vite + React +
TanStack Table, Recharts for charts, hand-rolled SVG for the timeline, chokidar to watch.
No `bun` on this machine. `tsx` needs `.mts` for top-level `await`.
