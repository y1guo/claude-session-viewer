# claude-session-viewer

A localhost web service for inspecting your Claude Code sessions: a sortable table of
every session, subagent hierarchy, live/idle status, a timeline visualization, and
token / context-window stats over a date range.

Reads `~/.claude/` read-only. Local-only, no telemetry, no network calls.

## Status

**Scoping.** Design is drafted; implementation has not started.

- [`docs/design.md`](docs/design.md) — design doc, including verified facts about the
  on-disk session format and pinned metric definitions.
- [`docs/HANDOFF.md`](docs/HANDOFF.md) — handoff notes and open questions.
