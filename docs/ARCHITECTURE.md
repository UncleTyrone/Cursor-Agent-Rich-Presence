# Architecture — Cursor Discord Rich Presence

Fork of [emd5953/cursor2discord](https://github.com/emd5953/cursor2discord).
Package id `agent-live-presence` (Marketplace slug — no `cursor`/`discord` tokens); display name Cursor Discord Rich Presence; settings `cursorDiscordRichPresence.*`.

## Data flow

```
VS Code providers ──┐
Claude plugin hooks ┤→ Snapshot Store → select → format → build → DiscordClient
Cursor Agent hooks ─┤                                      (5s coalesce)
Edit heuristic ─────┘
```

Detection is decoupled from Discord presentation. Providers only `store.patch`.
`src/presence/*` is pure and CLI-testable.

## Instrumentation

| Source | Mechanism | Snapshot fields |
|---|---|---|
| Editor / git / idle | VS Code APIs | `editor`, `git`, `lastInputAt`, … |
| Claude Code (basic) | Terminal shell execution | `claudeCode.sessions` |
| Claude Code (live) | Plugin hooks → `~/.claude/cursor-discord-rich-presence/sessions/` (CLI `ppid`; IDE panel uses `runtime:"ide"` + freshness, never the editor pid) | `claudeLive` |
| Cursor Agent (live) | `~/.cursor/hooks.json` → bridge → `~/.cursor/cursor-discord-rich-presence/agent-sessions/` | `cursorAgentLive` |
| Cursor Agent (fallback) | Edit-shape heuristic | `cursorAi` only when hooks **not** installed |

Priority (default): `claudeCode` → `cursorAi` → `editing` → `idle`.

## Parallel ops

`cursorAgentLive.operations[]` holds main + subagent work. `focusOperation` rotates
which op headlines the card about every 5s among parallel high-impact peers; `party.size` encodes
concurrency when more than one op is visible.

## CLI testing

- `npm test` — unit tests (vscode-free modules)
- `npm run test:scenarios` — golden activity scenarios
- `npm run sim -- --scenario <name>` — print Discord payload
- `npm run test:all` — typecheck + both test suites

See [COVERAGE.md](COVERAGE.md) and [COMMIT_SLICING.md](COMMIT_SLICING.md).
