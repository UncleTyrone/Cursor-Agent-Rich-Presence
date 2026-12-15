# Cursor Ultimate Rich Presence (`cursor2discord`)

Discord Rich Presence for [Cursor](https://cursor.com) — editing, **Cursor Agent** (official hooks), and **Claude Code** live activity.

Fork of [emd5953/cursor2discord](https://github.com/emd5953/cursor2discord). Package id and settings remain `cursor2discord.*` so feature commits can stay upstream-mergeable; branding is separate.

## Install (after publish)

```bash
cursor --install-extension UncleTyrone.cursor2discord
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

On activate (when `cursor2discord.cursorAgentHooks` is true), the extension reconciles observe-only entries into `~/.cursor/hooks.json` and copies the bridge to `~/.cursor/cursor2discord/agent-bridge.mjs`. Foreign hooks are preserved; turning the setting off removes only ours.

### Claude Code live detail

Same companion plugin path as upstream:

```
/plugin marketplace add UncleTyrone/cursor2discord
/plugin install cursor2discord
```

Optional tokens: `/cursor2discord:enable-tokens`.

## Privacy & toggles

- `cursor2discord.privacy.mode` — default **`full`**
- Per-activity toggles under `cursor2discord.activity.*` (shell, read, write, search, mcp, task, tab, thinking, model, tokens, workspace, file, git)

Even in `full`, command argv is sanitized (no env assignments / credential-shaped fragments).

## Development

```bash
npm install
npm run test:all          # typecheck + unit + scenarios (no Cursor install)
npm run sim -- --scenario cursor-agent-parallel
npm run typecheck
npm run package           # → cursor2discord-<version>.vsix
```

Docs: [ARCHITECTURE.md](docs/ARCHITECTURE.md) · [COVERAGE.md](docs/COVERAGE.md) · [LIMITATIONS.md](docs/LIMITATIONS.md) · [QA.md](docs/QA.md) · [PUBLISHING.md](docs/PUBLISHING.md) · [COMMIT_SLICING.md](docs/COMMIT_SLICING.md)

## License

MIT

Language icons are devicon (MIT). The Cursor and Claude marks are their owners’ trademarks, used to identify the products this extension reports on.
