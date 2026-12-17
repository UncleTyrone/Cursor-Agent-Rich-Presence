# Cursor Discord Rich Presence

Discord Rich Presence for [Cursor](https://cursor.com) that knows what your agents are doing.

Fork of [emd5953/cursor2discord](https://github.com/emd5953/cursor2discord).

![A Claude Code / Cursor Agent session on a real Discord profile](docs/discord-card.png)

<sub>An actual profile, mid-session. This is the full setup — the extension alone shows
editing and a plain Claude Code / Agent state; live tool detail, session title and token
counts need the [companion plugin](#live-claude-code-detail) (Claude) and Cursor Agent
hooks (on by default).</sub>

Other presence extensions work in Cursor, but report it as "VS Code" and are blind to the
two things a Cursor user actually spends the day doing: driving **Cursor Agent**, and
running **Claude Code**.

**Marketplace id:** `UncleTyrone.agent-live-presence` (slug avoids Marketplace bans on `cursor` / `discord` in the package id)  
**Display name:** Cursor Discord Rich Presence  
**Settings:** `cursorDiscordRichPresence.*`

## Install

Search **Cursor Discord Rich Presence** in Cursor's extensions panel, or:

```bash
cursor --install-extension UncleTyrone.agent-live-presence
```

If your build can't reach the marketplace, download the `.vsix` from
[Releases](https://github.com/UncleTyrone/Cursor-Discord-Rich-Presence/releases) and use
`cursor --install-extension agent-live-presence-*.vsix`, or the extensions panel's
`…` → **Install from VSIX**. Local builds: `npm run package` then install the VSIX.

Then reload the window. Icons use Discord Rich Presence Art Assets on the bundled
application — no Discord developer-portal upload for the default app ID. Override with
`cursorDiscordRichPresence.applicationId` only if you bring your own app (and upload
matching asset keys).

The one requirement is the **Discord desktop app, running**. Presence travels over a local
IPC socket that only the desktop client opens, so the browser client can never show it —
which is the usual answer to "I installed it and nothing happened". The status bar item
tells you which side is at fault: it reports the connection state, and clicking it is also
the kill switch.

## What it shows

| State | Line 1 | When |
|---|---|---|
| `claudeCode` | `Claude Code — editing client.ts` | Claude Code session (terminal and/or IDE plugin) |
| `cursorAi` | `Cursor Agent — running a command npm test` | Cursor Agent via hooks (or a conservative heuristic if hooks are off) |
| `editing` | `Editing client.ts` | otherwise |
| `idle` | `Idle` | no input for 5 minutes |

![The Discord card cycling through editing, a Claude Code session, and idle](docs/demo.gif)

<sub>Drawn from the strings the golden payload tests assert, not a screen capture — it
cannot drift from what the extension sends without a test failing first.</sub>

Default priority: **Claude Code → Cursor Agent → editing → idle**
(`cursorDiscordRichPresence.priority`).

The large image is always the **Cursor** mark, so the card reads as Cursor at a glance.
The badge under it is the **language** when Agent/Claude is touching a file, or
`cursor-ai` / Claude when there is no file language (Shell / sleep never inherits the open
editor’s `.ts`). Hovering the large image during an AI session shows the model (and Claude
token strip when enabled).

Parallel Cursor Agent / Claude Task work rotates on Discord’s ~3s rate-limit cadence and
sets `party.size` when more than one agent is visible (`2 agents`, `3 agents`, …).

### Cursor Agent hooks

On activate (when `cursorDiscordRichPresence.cursorAgentHooks` is true), the extension
reconciles observe-only entries into `~/.cursor/hooks.json` and copies the bridge to
`~/.cursor/cursor-discord-rich-presence/agent-bridge.mjs`. Foreign hooks are preserved;
turning the setting off removes only ours. Requires **Node on PATH**.

The heuristic “AI editing” fallback runs only when hooks are **not** installed, so it
cannot false-positive over a live hooks session.

## Live Claude Code detail

Out of the box, a Claude Code session shows as a plain state — the extension can see *that*
Claude is active, not what it's doing. To get the current tool, the file it's touching,
the session title and token usage, install the companion Claude Code plugin.

Inside Claude Code:

```
/plugin marketplace add UncleTyrone/Cursor-Discord-Rich-Presence
/plugin install cursor-discord-rich-presence
```

That gives you the tool, the file, the model and an accurate session timer. It adds hooks
that live inside the plugin and **does not touch your `~/.claude/settings.json`**. Remove it
with `/plugin uninstall cursor-discord-rich-presence`.

For tokens and context usage, additionally run:

```
/cursor-discord-rich-presence:enable-tokens
```

Tokens are the one thing hooks cannot see — Claude Code only exposes them to a `statusLine`
command, and that setting is user-scoped. So this step *does* change
`~/.claude/settings.json`. Claude Code makes the edit itself and shows you the diff; undo it
with `/statusline delete`. Token counts and context usage go on the card's second line —
no hover needed. The model name stays in the icon hover text.

Nothing in this project ever writes a Claude Code config file on its own (except via that
explicit skill). The IDE/panel path uses the same plugin sidecars as the CLI.

## Privacy

This broadcasts screen contents to a chat server, so the settings assume you care.

| `cursorDiscordRichPresence.privacy.mode` | Shows |
|---|---|
| `full` (default) | file names, workspace, git branch |
| `hideFileNames` | language only |
| `hideWorkspace` | file names, but no workspace, repo or session title |
| `minimal` | just the essentials — no language badge, no paths |

- `privacy.ignoredWorkspaces` — glob patterns where presence is **suppressed entirely**; no
  connection is opened at all.
- `privacy.ignoredFiles` — file names never shown. Defaults to
  `**/.env`, `**/.env.*`, `**/*.pem`, `**/*.key`.
- Per-activity toggles under `cursorDiscordRichPresence.activity.*` (shell, read, write,
  search, mcp, task, tab, thinking, other, model, tokens, workspace, file, git).
- Even in `full`, command argv is sanitized (no env assignments / credential-shaped
  fragments).
- The status bar item is a one-click kill switch, always.

From the Claude Code plugin, only a tool name, a file basename, and counters ever leave your
machine. Command lines are reduced to the binary (`npm`, not `npm run deploy -- --prod`), and
`tool_input` is never forwarded. The conversation transcript is never read.

## Templates

Every line is a template string. Variables that don't resolve collapse the punctuation around
them, so `{workspace} — {branch}` outside a git repo renders `my-project`, not `my-project —`.

`{file}` `{ext}` `{language}` `{relPath}` `{workspace}` `{repo}` `{branch}` `{repoUrl}`
`{line}` `{column}` `{lineCount}` `{problems}` `{cursorUptime}`

With Cursor Agent hooks: `{agentActivity}` `{agentTool}` `{agentVerb}` `{agentTarget}`
`{agentModel}` `{agentOpsSummary}`

With the Claude Code plugin: `{claudeActivity}` `{claudeOpsSummary}` `{tool}` `{verb}`
`{target}` `{model}` `{sessionTitle}` `{tokensIn}` `{tokensOut}` `{contextPercent}`
`{tokenSummary}` `{claudeUptime}`

## Known limitations

- **Discord rate limit** — at most one presence send ~every 3s. High-rank activities are
  latched through the coalesce window; short Write/Read/Grep are held so they still reach
  Discord. See [docs/LIMITATIONS.md](docs/LIMITATIONS.md).
- **Cursor Agent without hooks** is inference only — a generic “working” state for
  high-confidence edit bursts. Prefer hooks (`cursorDiscordRichPresence.cursorAgentHooks`).
- **Claude live detail needs the companion plugin** for tool/file/tokens; the IDE panel
  needs it for any Claude presence (locks alone are not a session signal).
- **Cloud Agents** — this fork installs **user** hooks; project-only hooks may not run in
  cloud environments the same way.
- Sticky last-file editor: focus to terminal/panel no longer Idle-flashes mid-command.

## Development

```bash
npm install
npm run test:all          # typecheck + unit + scenarios (no Cursor install)
npm run sim -- --scenario cursor-agent-parallel
npm run typecheck
npm run package           # → agent-live-presence-<version>.vsix
```

Design decisions are recorded in [SPEC.md](SPEC.md) and
[docs/specs/](docs/specs/), including the alternatives that were rejected and why.
Also: [ARCHITECTURE.md](docs/ARCHITECTURE.md) · [COVERAGE.md](docs/COVERAGE.md) ·
[LIMITATIONS.md](docs/LIMITATIONS.md) · [QA.md](docs/QA.md) ·
[COMMIT_SLICING.md](docs/COMMIT_SLICING.md).

Icons are generated, not hand-drawn: `python3 scripts/make-assets.py` (needs Pillow,
network access, and Chrome as the SVG renderer). The extension icon is drawn by
`python3 scripts/make-icon.py`, and the state-cycle GIF under **What it shows** by
`python3 scripts/make-demo.py`, from the strings the golden payload tests assert. The
card at the top is the one image that is a real screen capture, so it is the one that
can go stale — reshoot it when the card's layout changes. Discord presence icons are
uploaded as Rich Presence Art Assets on the bundled application (keys like `cursor`,
`typescript`, `cursor-ai`).

Live Discord end-to-end testing: run the `presence-live-suite` skill
(`skills/presence-live-suite/SKILL.md`).

Releasing is one tag. `.github/workflows/release.yml` builds, tests, publishes to Open VSX
and cuts the GitHub release on any `v*` tag, refusing to publish unless `package.json` and
the plugin's `plugin.json` agree with the tag. It needs one repository secret, `OVSX_PAT`.

Bump versions by hand, then tag to match:

```bash
npm version patch --no-git-tag-version   # package.json
# plugins/cursor-discord-rich-presence/.claude-plugin/plugin.json  → "version"
git commit -am "…"
git tag -a v0.2.4 -m v0.2.4              # -a matters: --follow-tags skips lightweight tags
git push --follow-tags
```

## License

MIT

Language icons are [devicon](https://github.com/devicons/devicon) (MIT). The Cursor and
Claude marks are their owners' trademarks, used to identify the products this extension
reports on.
