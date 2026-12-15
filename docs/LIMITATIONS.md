# Known limitations

1. **Discord rate limit** — at most one meaningful presence update ~every 15s; rapid tool chatter is coalesced.
2. **Hooks require Node on PATH** — Cursor Agent bridge is `node "…/agent-bridge.mjs"`.
3. **Claude live detail needs the companion plugin** — terminal detection alone shows a plain Claude state.
4. **Heuristic fallback never invents tools** — without hooks you only get a generic “working” Cursor Agent state for high-confidence edit bursts.
5. **Cloud Agents** — project hooks may run; user-level hooks do not. This fork installs user hooks.
6. **Asset CDN** — icons still pin to the upstream jsDelivr ref until you publish tagged assets on the fork.
7. **Default Discord application ID** — still upstream’s until you create Cursor Ultimate Rich Presence in the Discord Developer Portal.
