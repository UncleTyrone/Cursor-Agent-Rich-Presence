# Cursor Ultimate Rich Presence

Discord Rich Presence for [Cursor](https://cursor.com) — editing, **Cursor Agent** (official hooks), and **Claude Code** live activity.

Fork of [emd5953/cursor2discord](https://github.com/emd5953/cursor2discord). Extension id / settings namespace: `cursor-ultimate-rich-presence` / `cursorUltimateRichPresence.*`.

## Install (after publish)

```bash
cursor --install-extension UncleTyrone.cursor-ultimate-rich-presence
```

Or install a local VSIX: `npm run package` then **Install from VSIX**.

Requires the **Discord desktop** app. Status bar item is the connection indicator and kill switch.

## What it shows

| State | Line 1 | When |
|---|---|---|
| `claudeCode` | `Claude Code — editing client.ts` | Claude Code session (terminal and/or plugin) |
| `cursorAi` | `Cursor Agent — running a command npm test` | Cursor Agent via hooks (or conservative heuristic if hooks absent) |
| `editing` | `Editing client.ts` | otherwise |
| `idle` | `Idle` | no input for 5 minutes |

Default priority: **Claude Code → Cursor Agent → editing → idle**.

Parallel Cursor Agent / subagent work rotates on the Discord rate-limit cadence and sets `party.size` when more than one op is visible.

### Cursor Agent hooks

On activate (when `cursorUltimateRichPresence.cursorAgentHooks` is true), the extension reconciles observe-only entries into `~/.cursor/hooks.json` and copies the bridge to `~/.cursor/cursor-ultimate-rich-presence/agent-bridge.mjs`. Foreign hooks are preserved; turning the setting off removes only ours.

### Claude Code live detail

Same companion plugin path as upstream:

```
/plugin marketplace add UncleTyrone/Cursor-Ultimate-Rich-Presence
/plugin install cursor-ultimate-rich-presence
```

Optional tokens: `/cursor-ultimate-rich-presence:enable-tokens`.

## Privacy & toggles

- `cursorUltimateRichPresence.privacy.mode` — default **`full`**
- Per-activity toggles under `cursorUltimateRichPresence.activity.*` (shell, read, write, search, mcp, task, tab, thinking, model, tokens, workspace, file, git)

Even in `full`, command argv is sanitized (no env assignments / credential-shaped fragments).

## Development

```bash
npm install
npm run test:all          # typecheck + unit + scenarios (no Cursor install)
npm run sim -- --scenario cursor-agent-parallel
npm run typecheck
npm run package           # → cursor-ultimate-rich-presence-<version>.vsix
```

Docs: [ARCHITECTURE.md](docs/ARCHITECTURE.md) · [COVERAGE.md](docs/COVERAGE.md) · [LIMITATIONS.md](docs/LIMITATIONS.md) · [QA.md](docs/QA.md) · [PUBLISHING.md](docs/PUBLISHING.md) · [COMMIT_SLICING.md](docs/COMMIT_SLICING.md)

## License

MIT

Language icons are devicon (MIT). The Cursor and Claude marks are their owners’ trademarks, used to identify the products this extension reports on.
