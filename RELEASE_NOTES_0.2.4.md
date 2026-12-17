# Cursor Discord Rich Presence v0.2.4

First public UncleTyrone line through **0.2.4**. Fork of [emd5953/cursor2discord](https://github.com/emd5953/cursor2discord).

**Marketplace id:** `UncleTyrone.agent-live-presence`  
**Display name:** Cursor Discord Rich Presence  
**Settings:** `cursorDiscordRichPresence.*`  
**Unified version:** extension + Claude plugin both at `0.2.4`

**Full Changelog**: https://github.com/UncleTyrone/Cursor-Discord-Rich-Presence/compare/v0.1.5...v0.2.4

## What's new

### Branding

- Product name **Cursor Discord Rich Presence** (publisher `UncleTyrone`)
- Extension id `UncleTyrone.agent-live-presence` (Marketplace forbids `cursor` / `discord` in the package slug); settings `cursorDiscordRichPresence.*`
- Claude Code marketplace / plugin path: `UncleTyrone/Cursor-Discord-Rich-Presence` (plugin id `cursor-discord-rich-presence`)
- Bundled Discord application ID for this fork (override with `cursorDiscordRichPresence.applicationId`)
- Added `homepage` and `bugs` metadata; VSIX no longer ships hook tests or `SPEC.md`
- Updated product icon / Cursor mark assets for Discord’s circular crop
- Restored full README (hero card + demo GIF, privacy, templates, limitations) for this fork
- Legacy `cursor-ultimate-rich-presence` / `cursor2discord` hook markers stripped on reconcile

### Cursor Agent live presence

- Observe-only hooks installed into `~/.cursor/hooks.json` when `cursorDiscordRichPresence.cursorAgentHooks` is on
- Sidecar bridge reports tools, shell, MCP, Task/subagents, Tab, and thinking
- Parallel ops rotate on the Discord rate-limit cadence and set `party.size` when more than one op is visible
- Parent/worker family merge via explicit `parentConversationId` (no same-cwd guessing); co-spawn / quiet-clear guards so empty chats and leftovers do not inflate parties
- Heuristic “AI editing” fallback only when hooks are **not** installed (avoids false positives)
- Short Write/Read/Grep **held** through the coalesce window so they actually reach Discord (not only long Shells)
- Mid-turn thinking no longer wipes a live tool; cancelled Shell/Bash clears from the card
- Task “delegating” placeholders never headline over real work; abandoned running ops are dropped
- Pace `sleep` / `Start-Sleep` is demoted in rotation (still visible when nothing else is busy) so real writes/commands win
- Windows `/D:/…` cwd matching fixed so Agent work is not filtered out as “outside workspace”

### Claude Code live presence

- Companion plugin publishes tool / file / thinking / tokens (optional statusLine skill)
- **IDE panel parity** via runtime IDE sidecars (not terminal-only)
- Parallel Claude Task agents merge into Discord `party.size` and an **N agents** line (even when title/tokens are blank)
- Stable party through mid-spawn / quiet peers; Stop no longer wipes sibling rows mid-run
- Short tools expire cleanly; Shell/MCP are not falsely held or stacked into fake N-agent parties
- Fresh CLI sessions keep presence when a hook ppid dies; null-cwd orphans guarded
- Discord line says **agents** (not “ops”)

### Presence controls

- Per-activity toggles: shell, read, write, search, MCP, task, tab, thinking, other, model, tokens, workspace, file, git
- Privacy modes: `full` (default), `hideFileNames`, `hideWorkspace`, `minimal`
- Command argv always sanitized (no env assignments / credential-shaped fragments)
- Sticky last-file editor: focus to terminal/panel no longer Idle-flashes mid-command
- One **Cursor-boot** elapsed clock for Claude, Agent, and editing (no hours-long leftover sidecars; `elapsedTimeResetsOnFileChange` defaults **off**)
- Discord rate-limit / reconnect hardened: serialize connect-disconnect, reset coalesce on disconnect, republish on reconnect, clear presence on last-window shutdown

### Assets & badges

- Large image is always the **Cursor** mark; small badge is the **language** during Agent/Claude file work, or `cursor-ai` / Claude when there is no file language (Shell/sleep never inherits the open editor’s `.ts`)
- Discord-safe badge labels (`C lang`, `Cpp`, `CSharp` — never 1-char / `C++` / `C#` that blank the badge)
- Never strip images on `SET_ACTIVITY` failure; keep the connection
- Opaque black language plates, optically sized under the Cursor cube
- Icons use Discord **Rich Presence Art Assets** (portal keys like `cursor`, `typescript`, `cursor-ai`) — no CDN / GitHub SHA pin
- Large-image hover is **Model: …** only (no hooks/agents clutter)

### Reliability

- Permission hooks allow via sync stdout (no hang / false blocks)
- Safer merge ranking: real tools beat Task placeholders; Tab alone is not Agent; idle Task/thinking cleanup
- Workspace-scoped sidecar purge (no cross-window wipe)
- Long-running worker tools kept; Task placeholders TTL; 6h sidecar liveness window
- Legacy `cursor2discord` hook markers stripped on reconcile
- Git root matching on path-segment boundaries; sole-token bash secrets redacted
- Leadership / git / idle Bugbot E2E hardenings across config and Discord client

### Tooling / docs

- CLI test harness + scenarios (`npm run test:all`, `npm run sim`)
- Architecture, coverage, limitations, QA, and commit-slicing docs
- Live Discord **presence-live-suite** skills at repo root `skills/`, `.cursor/skills/`, and the Claude plugin
- Root `plugin.json` / `.cursor-plugin/plugin.json` for Grok Bot directory discovery

## Install

```bash
cursor --install-extension UncleTyrone.agent-live-presence
```

Or local VSIX: `npm run package` → install `agent-live-presence-0.2.4.vsix`.

Claude companion:

```
/plugin marketplace add UncleTyrone/Cursor-Discord-Rich-Presence
/plugin install cursor-discord-rich-presence
```
