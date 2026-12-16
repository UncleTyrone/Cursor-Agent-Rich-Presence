# Activity coverage matrix

| Activity | Detection | Scenario / test | Notes |
|---|---|---|---|
| Editing file | Editor provider | `editing` | |
| Idle | Idle timers | `idle` | |
| Claude Code terminal | Shell execution | bridge + select tests | No live tool detail |
| Claude Code IDE panel | Plugin hooks with `runtime:"ide"` | `claudeIde.test.ts`, bridge IDE identity | Lock alone is not a session signal |
| Claude Code live tool | Plugin PreToolUse (CLI or IDE) | `claude-live-tool` | Needs plugin; IDE reaps by freshness |
| Claude thinking | Plugin Stop | bridge.test.mjs | |
| Claude > Cursor Agent | Priority select | `claude-beats-cursor-agent` | |
| Cursor Agent shell | beforeShellExecution | `cursor-agent-shell`, hooks bridge test | |
| Cursor Agent tools | preToolUse | hookBridge.test.ts | |
| Cursor Agent subagents | subagentStart/Stop | `cursor-agent-parallel` | party.size |
| Cursor Agent thinking | stop / afterAgentThought | hookBridge.test.ts | |
| MCP tools | beforeMCPExecution | hookBridge categories | Toggle `activity.mcp` |
| Heuristic AI | Edit shape | `heuristic-fallback-without-hooks` | Only if hooks absent |
| Heuristic suppressed | Hooks installed | `heuristic-suppressed-when-hooks-installed` | No false positives |
| Activity toggles | Config | `activity-toggle-hides-shell` | |
| Privacy modes | Config | `privacy-minimal`, build privacy tests | Default `full` |
| Sanitizer | argv/env | sanitize.test.ts | Always on |

## Unsupported / limited

| Gap | Why |
|---|---|
| Cloud Agent user hooks | Cloud VMs do not load `~/.cursor/hooks.json` |
| CLI `afterAgentThought` / `afterAgentResponse` | Staff: not fired in local CLI |
| Discord update lag | ~15s coalesce |
| Out-of-editor Claude | Deferred (see claudecord-daemon.md) |
| Custom Discord App ID | Set before publish; see PUBLISHING.md |
