# Cursor Discord Rich Presence — Capability Inventory

Research date: 2026-12-15. Confidence tags: **CONFIRMED** (official docs or first-party staff statement), **LIKELY** (strong secondary evidence / competitor implementations / community reverse-engineering), **UNKNOWN** (unverified or conflicting).

Primary official sources:
- https://cursor.com/docs/hooks (also locale mirrors: `/cn/docs/hooks`, `/ja/docs/hooks`)
- https://cursor.com/docs/cli/overview and CLI headless/output-format docs
- https://cursor.com/docs/sdk/typescript
- https://docs.discord.com/developers/topics/rpc
- https://docs.discord.com/developers/rich-presence/using-with-the-embedded-app-sdk
- Staff updates: https://forum.cursor.com/t/cursor-cli-doesnt-send-all-events-defined-in-hooks/148316

---

## 1. Official Cursor Hooks API

**Verdict: CONFIRMED** — full event list and payload fields documented.

Config: `.cursor/hooks.json` (project) and/or `~/.cursor/hooks.json` (user). Also enterprise MDM + team (Enterprise) sources. Hooks are external processes: JSON on stdin → JSON on stdout.

### Event inventory (21 documented)

| Category | Events | Notes |
|---|---|---|
| Session / loop | `sessionStart`, `sessionEnd`, `beforeSubmitPrompt`, `afterAgentThought`, `afterAgentResponse`, `preCompact`, `stop` | |
| Tools | `preToolUse`, `postToolUse`, `postToolUseFailure`, `beforeShellExecution`, `afterShellExecution`, `beforeMCPExecution`, `afterMCPExecution`, `beforeReadFile`, `afterFileEdit` | |
| Subagents | `subagentStart`, `subagentStop` | Task tool |
| Tab (IDE only) | `beforeTabFileRead`, `afterTabFileEdit` | Inline completions |
| App lifecycle | `workspaceOpen` | IDE (+ docs say CLI can fire `workspaceOpen`) |

Source: https://cursor.com/docs/hooks (mirrored content verified via https://cursor.com/cn/docs/hooks). Independent enumeration: https://chrisnas.github.io/posts/2026-08-23_spying-on-cursor-hooks/

### Common input fields (all agent hooks)

| Field | Type | Purpose |
|---|---|---|
| `conversation_id` | string | Stable across turns |
| `generation_id` | string | Changes per user message |
| `model` | string | Legacy model slug |
| `model_id` | string? | Structured model id |
| `model_params` | `{id,value}[]`? | thinking/context/effort etc. |
| `hook_event_name` | string | Event name |
| `cursor_version` | string | App version |
| `workspace_roots` | string[] | Workspace roots |
| `user_email` | string\|null | Authenticated email |
| `transcript_path` | string\|null | Path to conversation transcript |

`workspaceOpen` omits conversation/model/transcript fields.

### MCP-specific payloads (CONFIRMED)

**`beforeMCPExecution`**
- In: `tool_name`, `tool_input` (JSON string), `mcp_server_name`, plus either `{url, mcp_server_url}` (HTTP/SSE) or `{command}` (stdio)
- Out: `permission: allow|deny|ask`, optional `user_message`, `agent_message`
- Fail-open by default; `failClosed: true` recommended for security

**`afterMCPExecution`** (observational)
- In: `tool_name`, `tool_input`, `mcp_server_name`, `result_json`, `duration` (ms, excludes approval wait)
- Also may include `mcp_server_url` for HTTP/SSE

Also: generic `preToolUse`/`postToolUse` fire for MCP tools too (`tool_name` can be MCP-shaped). Cloud HTTP MCP: `preToolUse`/`postToolUse` fire as `MCP:<tool_name>` with redacted `postToolUse` output; dedicated MCP hooks deferred in cloud.

### Presence-relevant hook signals

| Signal | Best events | Confidence |
|---|---|---|
| Agent session start/end | `sessionStart`, `sessionEnd`, `stop` | CONFIRMED |
| Active vs idle agent | `preToolUse`/`postToolUse` activity + `stop` | CONFIRMED |
| Model name | common `model` / `model_id` | CONFIRMED |
| File being edited/read | `afterFileEdit.file_path`, `beforeReadFile.file_path` | CONFIRMED |
| Subagent / multi-agent | `subagentStart`/`subagentStop` (`is_parallel_worker`, `modified_files`) | CONFIRMED |
| Prompt text | `beforeSubmitPrompt.prompt` | CONFIRMED (privacy-sensitive) |
| Thinking / final text | `afterAgentThought`, `afterAgentResponse` | CONFIRMED (IDE); CLI gap (see §2) |
| MCP tool activity | `beforeMCPExecution`/`afterMCPExecution` | CONFIRMED (IDE) |
| Tab-only editing | `afterTabFileEdit` | CONFIRMED |

---

## 2. Cursor CLI (`cursor agent` / cursor-agent) observability

**Hooks fire for CLI? — CONFIRMED partial, not full parity.**

Same config paths as IDE (`.cursor/hooks.json`, `~/.cursor/hooks.json`).

### Staff-confirmed CLI hook status (Apr–May 2026)

From Cursor staff (deanrie) on https://forum.cursor.com/t/cursor-cli-doesnt-send-all-events-defined-in-hooks/148316:

| Status | Events |
|---|---|
| Work in local CLI | `beforeShellExecution`, `afterShellExecution`, `afterFileEdit`, `postToolUse`, `stop`, `sessionStart` |
| Do **not** work in local CLI | `afterAgentResponse`, `afterAgentThought` |
| Earlier (Jan 2026) | Only shell hooks |

**MCP hooks in CLI:** **LIKELY** — Jan community reverse-engineering claimed `beforeMCPExecution`/`afterMCPExecution` executors exist in CLI (https://forum.cursor.com/t/cursor-cli-hooks/148511); staff April list did **not** explicitly include them. Treat as **test-before-rely**.

**Tab hooks in CLI:** N/A (IDE-only).

### CLI stream observability (CONFIRMED alternative to hooks)

Headless `--print` + `--output-format stream-json` (and related docs) emit NDJSON events: system init, user, assistant, tool_call, terminal `result` with token usage / request id. Staff explicitly recommends this as the workaround for missing CLI response/thought hooks.

Docs: https://cursor.com/docs/cli/reference/output-format (and CLI overview).

### Cloud agent hooks (CONFIRMED gaps)

Per official hooks docs + staff:
- Cloud runs project/team/enterprise hooks; **not** user `~/.cursor/hooks.json`
- Tool-level: `preToolUse`, `postToolUse`, shell/file hooks work
- Lifecycle (`sessionStart`/`sessionEnd`/`stop`/`afterAgentResponse`) — docs table vs staff statements diverge over time; staff May 2026: lifecycle hooks do **not** fire in cloud
- `beforeMCPExecution`/`afterMCPExecution`: **not** available in cloud (official docs); Self-Hosted Machines workers may fire them for worker-local MCP

---

## 3. MCP observability via hooks

| Environment | `beforeMCPExecution` / `afterMCPExecution` | Confidence |
|---|---|---|
| Cursor IDE Agent | Yes, full payloads | CONFIRMED |
| Cursor IDE via generic tool hooks | `preToolUse`/`postToolUse` also cover MCP | CONFIRMED |
| Local CLI | Possibly wired; not in staff “working” list | LIKELY / UNKNOWN — verify |
| Cloud agents | Explicitly unsupported | CONFIRMED |
| Self-hosted cloud workers | Docs: fire for MCP servers the worker runs | CONFIRMED (docs claim) |

**Presence implication:** MCP activity is a strong “agent is working” signal in IDE; do not depend on it for cloud presence.

Privacy: `tool_input` and `result_json` can contain secrets, URLs, file paths — redact before Discord.

---

## 4. Extension APIs unique to Cursor vs VS Code

| Capability | Status | Notes / sources |
|---|---|---|
| Standard VS Code Extension API | CONFIRMED | Cursor hosts VS Code-compatible extensions (editor events, status bar, config, git API) |
| Public Composer/Chat state API | CONFIRMED absent | Forum + extensions state no API to subscribe to chat messages / agent lifecycle from extension host (e.g. https://forum.cursor.com/t/how-to-subscribe-to-events-and-access-messages/29042; emd5953/cursor2discord README) |
| `vscode.lm` Cursor models | CONFIRMED not exposed (as of staff reply) | https://forum.cursor.com/t/vscode-lm-api-in-vscode-extensions/26563 |
| Composer command surface | LIKELY limited | `composer.newAgentChat` used; prompt-arg support added ~Cursor 2.3 (forum); not a presence API |
| Hooks as the real Cursor-unique surface | CONFIRMED | External process API, not an Extension API — best first-party instrumentation for agent presence |

**Implication for Discord RP:** Pure extensions can reliably show file/workspace/language (VS Code pattern). Agent-aware presence requires **hooks** (and/or transcript watching), not the Extension API alone.

---

## 5. Competing / related projects

### voidzxcdev/cursor-presence — Discord RP via hooks + companion

- **Detects:** Agent phase, Tab language, finished turn, open, idle; model; agent file language logo; codebase size
- **How:** Cursor hooks write sanitized fields to `~/.cursor-presence/state`; background companion talks to Discord IPC; lifecycle tied to Cursor process
- **Privacy:** Explicitly never shows project/folder/full paths/prompts/commands/contents/account; protected filename patterns
- **Source:** https://github.com/voidzxcdev/cursor-presence
- **Confidence:** CONFIRMED (project README)

### ofershap/cursor-office — IDE visualization (not Discord)

- **Detects:** writing/editing, reading, shell, subagent spawn, idle, celebrate after real edits, errors
- **How:** Cursor hooks API → state file; fallback transcript file watching
- **Source:** https://github.com/ofershap/cursor-office
- **Note:** Ambient office UI in bottom panel — pattern useful for presence state machine, not RP itself
- **Confidence:** CONFIRMED

### dylannnnn111/agent-cursor — multi-agent editor overlays (not Discord)

- **Detects:** Per-agent file/line focus, tool action, edits (Claude/Codex/Gemini/Qwen/**Cursor**/Copilot/OpenCode/Kimi/Windsurf)
- **How:** Installs after-hooks into each agent’s hook config; normalizes to `~/.agent-cursor/events.jsonl`; VS Code extension watches log
- **Cursor notes:** `~/.cursor/hooks.json`; after-tool and after-edit only; never uses before-hooks (so cannot block)
- **Source:** https://github.com/dylannnnn111/agent-cursor
- **Confidence:** CONFIRMED

### Taxperia.cursor-presence — classic editor Discord RP

- **Detects:** Active file, workspace, language artwork, elapsed edit time, idle; Cursor/VS Code/TaxCode branding
- **How:** Standard VS Code extension events + Discord IPC (no agent hooks)
- **Source:** https://marketplace.visualstudio.com/items?itemName=Taxperia.cursor-presence
- **Confidence:** CONFIRMED

### iCrawl/discord-vscode — canonical VS Code Discord Presence

- **Detects:** Editing file, language (200+), workspace enable/disable, debug mode, Insiders vs Stable, custom strings
- **How:** VS Code API → Discord RPC; no Cursor agent awareness
- **Source:** https://marketplace.visualstudio.com/items?itemName=icrawl.discord-vscode
- **Confidence:** CONFIRMED

### Adjacent (useful patterns, not in original list)

| Project | Detection method | Confidence |
|---|---|---|
| emd5953/cursor2discord | Extension: edit-shape inference for Cursor AI + terminal process for Claude Code; optional Claude hooks plugin | CONFIRMED (README); Cursor AI = LIKELY inference only |
| howznguyen/discord-coding-status | Process detection for Cursor (claims no Cursor lifecycle hooks); optional quota via `state.vscdb` | CONFIRMED README; “no hooks” claim is outdated vs Cursor Hooks API — treat as LIKELY stale |
| preschian/agentcord | Watches `~/.cursor/projects/**/agent-transcripts`, ACP sessions, T3 sqlite | CONFIRMED (PR description) |

---

## 6. Local Cursor state / logs / transcripts

Paths commonly watched by extensions, DFIR notes, and presence tools. Mix of **CONFIRMED** (hook docs / env vars) and **LIKELY** (community DFIR / SIEM writeups; Cursor does not fully document layout).

### Under `~/.cursor` (Windows: `%USERPROFILE%\.cursor`)

| Path | Contents | Risk | Confidence |
|---|---|---|---|
| `hooks.json` + `hooks/` | User hooks | Hook scripts can exfiltrate | CONFIRMED |
| `projects/<slug>/agent-transcripts/**/*.jsonl` | Prompts, agent text, tool requests | **High** — secrets in prompts | LIKELY layout; path exposed as `transcript_path` / `CURSOR_TRANSCRIPT_PATH` (CONFIRMED) |
| `ai-tracking/ai-code-tracking.db` | AI code tracking | Medium | LIKELY (observed on disk / DFIR) |
| `cli-config.json`, `agent-cli-state.json`, `ide_state.json` | CLI/IDE state | Medium | LIKELY |
| `mcp.json` (if present) | MCP server defs (may include secrets in env) | **High** | CONFIRMED concept |
| `chats/**/store.db` | Chat stores | **High** | LIKELY |
| `projects/.../terminals`, `canvases`, `mcps` | Runtime artifacts | Medium–High | LIKELY |

### Under app data (VS Code-style)

| Platform | Path |
|---|---|
| Windows | `%APPDATA%\Cursor\User\globalStorage\state.vscdb` (+ WAL/SHM) |
| macOS | `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` |
| Linux | `~/.config/Cursor/User/globalStorage/state.vscdb` |

Also: `workspaceStorage/*/state.vscdb`, `conversation-search.db`, logs under Cursor app data.

**Privacy risks (CONFIRMED / LIKELY):**
- Transcripts and `state.vscdb` hold prompts, code snippets, composer bubbles; auth tokens reported in same SQLite (`cursorAuth/*`) — **do not scrape for Discord**
- Hook payloads include `user_email`, full prompts, file contents (`beforeReadFile.content`), shell output, MCP results
- Presence projects that watch transcripts inherit full conversation sensitivity
- Broadcasting file/workspace names to Discord is public profile data (Discord itself warns RP is public)

Sources: https://cursor.com/docs/hooks; https://www.signalscorps.com/blog/logging-in-cursor/; https://dfirhub.com/artifact/cursor; https://r3nzsec.github.io/irflow-timeline/dfir-tips/ai-apps/cursor

---

## 7. Discord Rich Presence constraints

### Transport

- Local Discord **desktop** IPC/RPC required; browser/mobile Discord cannot show app RP — CONFIRMED (all presence projects + Discord RPC model)
- Command: `SET_ACTIVITY` — https://docs.discord.com/developers/topics/rpc

### Rate limits

| Claim | Status |
|---|---|
| Gateway / game status: **5 updates per 20 seconds** | CONFIRMED via Discord Game SDK docs & community citation of gateway guidance; echoed by `discord_game_sdk` crate |
| Historical RPC docs: **1 update / 15 seconds** (SDK queues) | Historical; many extensions still coalesce ~15s |
| Practical policy | Debounce ≤1 update / 4s, coalesce to latest — LIKELY best practice |

### Assets

- Upload up to **300** Rich Presence art assets per app; recommended **1024×1024**; keys **lowercased** after upload — CONFIRMED (Embedded App / RP docs)
- `large_image` / `small_image`: uploaded key or external URL (in modern Activity flows)
- Historical C RPC header: image keys ~32 bytes, text ~128 bytes — LIKELY still safe to respect though not restated in current docs

### Party size (multi-agent)

- `party: { id, size: [current, max] }` renders as `(current of max)` — CONFIRMED
- Suitable mapping: `current` = live agents/subagents, `max` = cap you choose
- Discord shows **one** activity per user — concurrent multi-tool presence tools must elect a winner (confirmed by discord-coding-status / agentcord patterns)

### Activity fields useful for Cursor presence

`details`, `state`, `timestamps.start`, `assets`, `party`, optional buttons (max 2 on some surfaces).

---

## 8. Cursor SDK / Agent SDK (presence-related)

**Package:** `@cursor/sdk` — https://cursor.com/docs/sdk/typescript · https://www.npmjs.com/package/@cursor/sdk · https://cursor.com/blog/typescript-sdk

| Capability | Presence relevance | Confidence |
|---|---|---|
| `Agent.create` local/cloud | Spawns programmatic agents (not IDE Composer instrumentation) | CONFIRMED |
| `run.stream()` events: system, user, assistant, thinking, tool_call, status, usage, request | Excellent observability for **SDK-launched** agents | CONFIRMED |
| `run.onDidChangeStatus` / `run.status` | running/finished/error/cancelled | CONFIRMED |
| Cloud status events | CREATING/RUNNING/FINISHED/ERROR/CANCELLED/EXPIRED | CONFIRMED |
| Discord / Rich Presence APIs | **None** | CONFIRMED absent |
| Observing IDE Composer sessions via SDK | **No** documented bridge | CONFIRMED absent |

**Implication:** SDK is the right surface for bots/CI presence of *your* agents; Hooks remain the right surface for *user’s Cursor IDE* presence.

---

## Detection-method matrix (for Discord RP instrumentation)

| Detection method | What you can show | CONFIRMED / LIKELY / UNKNOWN |
|---|---|---|
| VS Code Extension API (file/workspace/debug/idle) | Editing file, language, workspace, idle | **CONFIRMED** |
| Cursor Hooks — session lifecycle | In agent / finished / aborted | **CONFIRMED** (IDE); **LIKELY** CLI subset |
| Cursor Hooks — tool/file/shell | Phase (read/edit/shell), file basename | **CONFIRMED** (IDE); CLI partial **CONFIRMED**/test |
| Cursor Hooks — MCP | MCP tool name/server (redact args) | **CONFIRMED** (IDE); cloud **CONFIRMED** no; CLI **UNKNOWN**/LIKELY |
| Cursor Hooks — subagents | Multi-agent party size | **CONFIRMED** |
| Cursor Hooks — model fields | Model name on card | **CONFIRMED** |
| CLI `--output-format stream-json` | Tool/assistant/usage for headless agent | **CONFIRMED** |
| `@cursor/sdk` stream | Same for SDK agents | **CONFIRMED** |
| Watch `agent-transcripts` JSONL | Reconstruct agent activity | **LIKELY** (undocumented format; high privacy risk) |
| Watch `state.vscdb` / auth | Composer state / quota | **LIKELY**; **do not** send secrets to Discord |
| Infer Cursor AI from edit shape | “Vibing with AI” without hooks | **LIKELY** (cursor2discord); false positives possible |
| Process detection (Cursor.exe / cursor-agent) | App open vs closed | **CONFIRMED** technique; coarse |
| Extension API for Composer state | Direct chat subscription | **CONFIRMED** unavailable |
| Discord party for multi-agent count | `(n of m)` on profile | **CONFIRMED** Discord field; mapping **LIKELY** |

---

## Recommended instrumentation stack (synthesis)

1. **Primary (IDE agent-aware):** user/project `hooks.json` observing `sessionStart`/`stop`/`preToolUse`/`afterFileEdit`/`subagentStart|Stop` (+ MCP if needed) → local state file → Discord IPC companion (pattern: voidzxcdev/cursor-presence, cursor-office).
2. **Secondary (editor-only fallback):** VS Code events for file/language/idle (Taxperia / iCrawl pattern).
3. **CLI:** rely on confirmed CLI hooks + `stream-json` for headless; do not assume IDE hook parity.
4. **Never** push raw `transcript_path` contents, prompts, emails, MCP results, or auth DB fields to Discord.
5. **Rate-limit** SET_ACTIVITY (target ≤5/20s; coalesce).
6. **Multi-agent:** use `party.size` and/or small_image badge; elect one presence winner if multiple companions run.

---

## Open unknowns

1. Exact current CLI support for `beforeMCPExecution`/`afterMCPExecution`/`preToolUse`/`beforeReadFile`/`sessionEnd`/`workspaceOpen` (staff list incomplete vs code analysis).
2. Whether cloud docs table claiming `afterAgentResponse`/`stop` support has caught up to May 2026 staff “lifecycle don’t fire” statement.
3. Stable public schema for `agent-transcripts` JSONL (only path is first-party via `transcript_path`).
4. Whether Cursor will expose a first-party Extension API for Composer status (no evidence as of research date).
