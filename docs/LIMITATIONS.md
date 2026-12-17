# Known limitations

1. **Discord rate limit** — at most one presence send ~every 3s. High-rank activities (writes/commands) are latched through the coalesce window so a brief tool is not overwritten by Editing before Discord sees it. Cursor also **holds** the last Write/Read/Grep for that same window after the tool finishes — otherwise `postToolUse`→thinking made sub-second tools invisible (only long Shells showed). Focus moving to a terminal/panel no longer clears the last file editor.
2. **Hooks require Node on PATH** — Cursor Agent bridge is `node "…/agent-bridge.mjs"`.
3. **Claude live detail needs the companion plugin** — terminal detection alone shows a plain Claude state; the VS Code/Cursor panel needs the plugin for any Claude presence (IDE locks outlive chats, so they are not a session signal). Install with `/plugin install cursor-ultimate-rich-presence`.
4. **Hosts without shell-integration APIs** — long terminal commands may not refresh activity mid-run; sticky last-file editor still avoids the Idle flash when focus moves to the terminal.
5. **Stale IDE lock-pid sidecars** — an intermediate plugin build briefly stamped the editor pid; if that file remains after the IDE lock is gone and `SessionEnd` never ran, delete `~/.claude/cursor-ultimate-rich-presence/sessions/` or run one more Claude turn (rewrites `runtime`).
6. **Heuristic fallback never invents tools** — without hooks you only get a generic “working” Cursor Agent state for high-confidence edit bursts.
7. **Cloud Agents** — project hooks may run; user-level hooks do not. This fork installs user hooks.

## Resolved (shipped)

- **Rich Presence Assets** — icons are Discord portal art-asset keys (`cursor`, `typescript`, …) uploaded on the bundled application. No CDN / GitHub pin.
- **Default Discord application ID** — ships as Cursor Ultimate Rich Presence (`DEFAULT_APPLICATION_ID` in `src/constants.ts`). Override with `cursorUltimateRichPresence.applicationId` only if you want your own app.
- **Live suite skill** — repo-root `skills/presence-live-suite/` (also mirrored under `.cursor/skills/` and the Claude plugin) for Discord presence end-to-end testing.
