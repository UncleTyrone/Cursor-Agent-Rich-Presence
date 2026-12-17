#!/usr/bin/env node
/**
 * Observe-only Cursor Agent bridge for cursorAgentRichPresence.
 *
 * Reads hook JSON from stdin, merges a sanitized sidecar under
 * ~/.cursor/cursor-agent-rich-presence/agent-sessions/ (or CURSOR_AGENT_RP_STATE_DIR).
 * Never blocks or modifies tool input.
 *
 * Permission hooks (preToolUse, beforeShell*, beforeMCP*, beforeReadFile,
 * beforeTabFileRead, subagentStart) must print `{"permission":"allow"}` —
 * empty stdout + exit 0 is treated as invalid JSON and Cursor blocks the
 * action. On hard failure, exit non-zero so Cursor fail-opens.
 *
 * Liveness: do not stamp process.ppid — Cursor's hook parent is the IDE or a
 * short-lived shell, not a session process. Sidecars use pid:null and the
 * extension reaps by updatedAt staleness.
 */

import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { argv } from "node:process";
import { pathToFileURL } from "node:url";

const SIDECAR_VERSION = 1;
const SECRETISH =
  /(api[_-]?key|token|secret|password|passwd|authorization|bearer|sk-[a-z0-9]|AKIA[0-9A-Z])/i;

function stateRoot() {
  if (process.env.CURSOR_AGENT_RP_STATE_DIR) return process.env.CURSOR_AGENT_RP_STATE_DIR;
  // Legacy envs from prior package names.
  if (process.env.CURSOR_DISCORD_RP_STATE_DIR) return process.env.CURSOR_DISCORD_RP_STATE_DIR;
  if (process.env.CURSOR_ULTIMATE_RP_STATE_DIR) return process.env.CURSOR_ULTIMATE_RP_STATE_DIR;
  return join(homedir(), ".cursor", "cursor-agent-rich-presence");
}

function sessionsDir() {
  return join(stateRoot(), "agent-sessions");
}

const VERBS = {
  Edit: "editing",
  Write: "writing",
  StrReplace: "editing",
  NotebookEdit: "editing",
  Read: "reading",
  Shell: "running a command",
  Bash: "running a command",
  Task: "delegating",
  WebFetch: "reading the web",
  WebSearch: "searching the web",
  Grep: "searching",
  Glob: "looking for files",
  TodoWrite: "updating the plan",
  TabRead: "reading",
  TabWrite: "editing",
};

export {
  applyPayload,
  targetOf,
  categoryFor,
  redactIfSecret,
  isPermissionEvent,
  sanitizeSubagentId,
  pathFor,
};

const PERMISSION_EVENTS = new Set([
  "preToolUse",
  "beforeShellExecution",
  "beforeMCPExecution",
  "beforeReadFile",
  "beforeTabFileRead",
  "subagentStart",
]);

function isPermissionEvent(event) {
  return typeof event === "string" && PERMISSION_EVENTS.has(event);
}

function main() {
  let event = null;
  try {
    const payload = readStdin();
    if (!payload) return finish(null, false);
    event = payload.hook_event_name ?? null;
    applyPayload(payload);
    finish(event, true);
  } catch {
    finish(event, false);
  }
}

/**
 * Permission hooks: allow JSON + exit 0 on success; exit 1 (fail-open) on error.
 * Observational hooks: exit 0 on success; exit 1 on error (also fail-open).
 *
 * Use writeSync(1, …) then exit — async stdout.write callbacks may never run
 * when the hook host's pipe is broken/full (common on Windows), hanging until
 * Cursor times out and hard-blocks the tool. writeSync flushes before exit.
 */
function finish(event, ok) {
  if (isPermissionEvent(event)) {
    if (ok) {
      try {
        writeSync(1, `${JSON.stringify({ permission: "allow" })}\n`);
        process.exit(0);
      } catch {
        process.exit(1);
      }
      return;
    }
    process.exit(1);
    return;
  }
  process.exit(ok ? 0 : 1);
}

function readStdin() {
  try {
    const raw = readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const SUBAGENT_STALE_MS = 20_000;
const TAB_STALE_MS = 15_000;
const RUNNING_TOOL_STALE_MS = 90_000;
const RUNNING_READ_STALE_MS = 25_000;
const RUNNING_SHELL_STALE_MS = 30 * 60 * 1000;
const THINKING_STALE_MS = 10 * 60 * 1000;

function applyPayload(payload) {
  const event = payload.hook_event_name;
  const conversationId = str(payload.conversation_id);
  if (!conversationId) return null;

  if (event === "sessionEnd") {
    return withSidecarLock(conversationId, () => {
      remove(conversationId);
      return null;
    });
  }

  return withSidecarLock(conversationId, () => applyPayloadLocked(payload, conversationId, event));
}

function applyPayloadLocked(payload, conversationId, event) {
  const previous = read(conversationId);
  const now = Date.now();
  const cwd = normalizeWindowsCwd(
    str(payload.cwd) ??
      (Array.isArray(payload.workspace_roots) ? str(payload.workspace_roots[0]) : null) ??
      previous?.cwd ??
      null,
  );
  const model = str(payload.model_id) ?? str(payload.model) ?? previous?.model ?? null;
  // Cursor often sets parent_conversation_id === conversation_id on the parent.
  // Only persist a real cross-conversation parent link.
  const rawParent = str(payload.parent_conversation_id);
  const parentConversationId =
    rawParent && rawParent !== conversationId
      ? rawParent
      : previous?.parentConversationId && previous.parentConversationId !== conversationId
        ? previous.parentConversationId
        : null;

  const base = {
    version: SIDECAR_VERSION,
    conversationId,
    parentConversationId,
    // Never process.ppid — Cursor hook parents are not the agent session.
    pid: null,
    cwd,
    model,
    startedAt: previous?.startedAt ?? now,
    updatedAt: now,
    operations: reapStaleSubagents(previous?.operations ? [...previous.operations] : [], now),
  };

  if (event === "sessionStart") {
    return write(conversationId, { ...base, startedAt: now, operations: [] });
  }

  // Thought / response — keep a fresh headline tool. Wiping to thinking while
  // toolHold still had Write is why Discord stuck on "writing a-write.ts"
  // through the first Grep.
  if (event === "afterAgentThought" || event === "afterAgentResponse") {
    const mainId = `${conversationId}:main`;
    const prev = base.operations.find((o) => o.id === mainId);
    if (
      prev &&
      prev.phase !== "thinking" &&
      prev.category !== "thinking" &&
      prev.category !== "tab" &&
      !isTaskPlaceholder(prev) &&
      now - prev.since < 3_000
    ) {
      return write(conversationId, base);
    }
    const verb = event === "afterAgentResponse" ? "responding" : "thinking";
    const op = midTurnThinking(mainId, null, model, now, verb, prev);
    const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
    return write(conversationId, { ...base, operations: upsert(ops, op) });
  }

  if (event === "stop") {
    // Turn ended → waiting for the user. Do NOT write a "thinking" op: the
    // extension would show "Cursor Agent — thinking" until the next tool, which
    // is what you see when you open Discord between turns. Clear ops so
    // presence falls back to editing.
    return write(conversationId, { ...base, operations: [] });
  }

  if (
    event === "preToolUse" ||
    event === "beforeShellExecution" ||
    event === "beforeMCPExecution" ||
    event === "beforeReadFile" ||
    event === "beforeTabFileRead" ||
    event === "afterTabFileEdit" ||
    event === "subagentStart"
  ) {
    const op = startOp(payload, conversationId, model, now);
    if (!op) return write(conversationId, base);
    let ops = base.operations;
    if (op.category === "tab") {
      // Tab must not wipe :main Agent tools.
      ops = base.operations;
    } else if (op.kind === "main") {
      ops = ops.filter((o) => o.kind === "subagent" || o.category === "tab");
    } else {
      // subagentStart follows Task preToolUse — drop the parent Task spawn row
      // so party size is workers only, not Task + worker.
      ops = ops.filter((o) => !(o.kind === "main" && o.tool === "Task"));
    }
    return write(conversationId, { ...base, operations: upsert(ops, op) });
  }

  if (event === "afterFileEdit") {
    // Cursor often signals edits here — record a write, never wipe to thinking.
    const input = coerceInput(payload.tool_input);
    const file =
      str(payload.file_path) ?? str(input?.file_path) ?? str(input?.path);
    const tool = str(payload.tool_name) ?? "Write";
    const op = {
      id: `${conversationId}:main`,
      parentId: null,
      kind: "main",
      tool,
      verb: VERBS[tool] ?? "writing",
      target: file ? displayFileTarget(basename(file)) : null,
      phase: "running",
      since: now,
      model,
      category: categoryFor(tool, event),
    };
    const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
    return write(conversationId, { ...base, operations: upsert(ops, op) });
  }

  if (event === "postToolUseFailure") {
    // Failed tool → mid-turn thinking (still the agent's turn).
    const sub = subagentOpId(conversationId, payload);
    if (sub) {
      return write(conversationId, {
        ...base,
        operations: upsert(base.operations, midTurnThinking(sub, `${conversationId}:main`, model, now)),
      });
    }
    const thinking = midTurnThinking(`${conversationId}:main`, null, model, now);
    const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
    return write(conversationId, { ...base, operations: upsert(ops, thinking) });
  }

  if (event === "subagentStop") {
    const id = subagentOpId(conversationId, payload);
    if (id) {
      return write(conversationId, {
        ...base,
        operations: base.operations.filter((o) => o.id !== id),
      });
    }
    // Cursor's subagentStop schema often omits subagent_id — retire one worker
    // by type/target match, else the newest subagent, never :main.
    const next = removeOneSubagent(base.operations, payload);
    return write(conversationId, { ...base, operations: next });
  }

  if (event === "afterShellExecution" || event === "afterMCPExecution") {
    // Shell/MCP finished or was cancelled (Esc). Keeping phase:"running" left
    // Discord stuck on "running a command …" until the 30m shell TTL.
    return endLongRunningTool(conversationId, base, payload, model, now);
  }

  if (event === "postToolUse") {
    const tool = str(payload.tool_name);
    // Shell/MCP must end immediately (long TTL otherwise). Short tools keep
    // phase:running on disk so a 250ms fs.watch debounce still sees Write/Read
    // (toolHold alone never latches a tool that never hit the scan). Merge
    // expireQuietShortTools demotes quiet leftovers so they cannot stick while
    // a sibling mid-turn thinker keeps the party clock hot.
    if (tool === "Shell" || tool === "Bash" || (tool && /^mcp:/i.test(tool))) {
      return endLongRunningTool(conversationId, base, payload, model, now);
    }
    return write(conversationId, base);
  }

  return write(conversationId, base);
}

/** Shell/MCP ended — flip to mid-turn thinking so Discord can leave the command. */
function endLongRunningTool(conversationId, base, payload, model, now) {
  const sub = subagentOpId(conversationId, payload);
  if (sub) {
    return write(conversationId, {
      ...base,
      operations: upsert(
        base.operations.filter((o) => o.id !== sub),
        midTurnThinking(sub, `${conversationId}:main`, model, now),
      ),
    });
  }
  const thinking = midTurnThinking(`${conversationId}:main`, null, model, now);
  const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
  return write(conversationId, { ...base, operations: upsert(ops, thinking) });
}

function midTurnThinking(id, parentId, model, now, verb = "thinking", previous) {
  // Preserve since across thought chunks so Discord elapsed + hash stay stable.
  const since =
    previous &&
    previous.id === id &&
    previous.phase === "thinking" &&
    previous.category === "thinking" &&
    previous.verb === verb
      ? previous.since
      : now;
  return {
    id,
    parentId,
    kind: parentId ? "subagent" : "main",
    tool: null,
    verb,
    target: null,
    phase: "thinking",
    since,
    model,
    category: "thinking",
  };
}

function startOp(payload, conversationId, model, now) {
  const event = payload.hook_event_name;
  let tool = str(payload.tool_name);
  if (!tool && event === "beforeShellExecution") tool = "Shell";
  if (!tool && event === "subagentStart") tool = "Task";
  if (!tool && event === "beforeReadFile") tool = "Read";
  if (!tool && event === "beforeTabFileRead") tool = "TabRead";
  if (!tool && event === "afterTabFileEdit") tool = "TabWrite";
  // Normalize MCP names from beforeMCP* and preToolUse (`mcp:…` / bare server tools).
  if (
    tool &&
    (event === "beforeMCPExecution" ||
      event === "afterMCPExecution" ||
      /^mcp:/i.test(tool))
  ) {
    if (!/^mcp:/i.test(tool)) tool = `MCP:${tool}`;
    else tool = `MCP:${tool.slice(4)}`;
  }
  if (!tool) return null;

  // Only mark subagent when we have a distinct sanitized id — otherwise a
  // parallel worker without subagent_id would overwrite :main as kind:subagent.
  const isSub = sanitizeSubagentId(payload.subagent_id) !== null;

  return {
    id: opId(conversationId, payload, tool),
    parentId: isSub ? `${conversationId}:main` : null,
    kind: isSub ? "subagent" : "main",
    tool,
    verb: VERBS[tool] ?? (String(tool).startsWith("MCP:") ? "using MCP" : "working"),
    target: targetOf(payload, tool),
    phase: "running",
    since: now,
    model,
    category: categoryFor(tool, event),
  };
}

function targetOf(payload, tool) {
  const input = coerceInput(payload.tool_input);

  if (tool === "Shell" || tool === "Bash" || payload.hook_event_name === "beforeShellExecution") {
    return bashTarget(str(payload.command) ?? str(input?.command));
  }

  const file =
    str(payload.file_path) ?? str(input?.file_path) ?? str(input?.notebook_path) ?? str(input?.path);
  if (file) return displayFileTarget(basename(file));

  if (tool === "Task" || payload.hook_event_name === "subagentStart") {
    return redactIfSecret(str(payload.subagent_type) ?? str(input?.subagent_type));
  }

  if (/^mcp:/i.test(String(tool))) return redactIfSecret(String(tool).replace(/^mcp:/i, ""));

  if (tool === "Grep" || tool === "Glob") {
    const scope = str(input?.path);
    return scope ? displayFileTarget(basename(scope)) : null;
  }

  if (tool === "WebFetch") {
    const url = str(input?.url);
    if (!url) return null;
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  }

  return null;
}

function redactIfSecret(value) {
  if (!value) return null;
  return SECRETISH.test(value) ? null : value;
}

/** Collapse Cursor dump / UUID asset names — Discord should not say "writing image-a1b2….png". */
function displayFileTarget(name) {
  if (!name) return null;
  if (SECRETISH.test(name)) return null;
  if (/^image-[0-9a-f]{8}-[0-9a-f-]+\.(png|jpe?g|gif|webp)$/i.test(name)) return "an image";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(name)) return "a file";
  if (/\.tmp$/i.test(name) || name.endsWith(".json.lock")) return null;
  return name;
}

export { displayFileTarget };

function categoryFor(tool, event) {
  if (event === "afterAgentThought" || event === "stop") return "thinking";
  if (event === "beforeMCPExecution" || event === "afterMCPExecution") return "mcp";
  const t = String(tool).toLowerCase();
  // Prefix only — match types.categoryForTool (not t.includes("mcp")).
  if (t.startsWith("mcp")) return "mcp";
  if (t === "shell" || t === "bash") return "shell";
  if (t.includes("tab")) return "tab";
  if (t === "read") return "read";
  if (t === "write" || t === "edit" || t === "strreplace" || t === "notebookedit") return "write";
  if (t === "grep" || t === "glob" || t === "websearch" || t === "webfetch") return "search";
  if (t === "task") return "task";
  return "other";
}

/** Binary (+ bare subcommand). Collapse credential-shaped lines to the binary. */
function bashTarget(command) {
  if (!command) return null;
  const tokens = command.trim().split(/\s+/);
  while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
  const cleaned = tokens.join(" ");
  if (!cleaned) return null;

  const binary = tokens[0] ? basename(tokens[0]) : null;
  if (!binary || !/^[a-z0-9._-]+$/i.test(binary)) return null;
  // Sole secret-shaped token must not become the presence target.
  if (SECRETISH.test(binary)) return null;

  // Match util/sanitize safeCommandFragment: `npm token` / `gh secret` → binary only.
  if (SECRETISH.test(cleaned)) return binary;

  const second = tokens[1];
  if (second && /^[a-z][a-z0-9-]*$/i.test(second) && !SECRETISH.test(second)) {
    return `${binary} ${second}`;
  }
  return binary;
}

function basename(value) {
  return value.split(/[\\/]/).pop() || null;
}

function coerceInput(value) {
  if (!value) return null;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }
  if (typeof value === "object") return value;
  return null;
}

function sanitizeSubagentId(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const cleaned = value.replace(/[\r\n\0]/g, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function subagentOpId(conversationId, payload) {
  const sub = sanitizeSubagentId(payload.subagent_id);
  return sub ? `${conversationId}:sub:${sub}` : null;
}

function isTaskPlaceholder(op) {
  return op.tool === "Task" || op.category === "task";
}

function runningStaleLimitMs(op) {
  if (op.category === "shell" || op.tool === "Shell" || op.tool === "Bash") {
    return RUNNING_SHELL_STALE_MS;
  }
  if (op.category === "mcp" || (op.tool != null && /^mcp:/i.test(op.tool))) {
    return RUNNING_SHELL_STALE_MS;
  }
  if (
    op.category === "read" ||
    op.category === "search" ||
    op.tool === "Read" ||
    op.tool === "Grep" ||
    op.tool === "Glob" ||
    op.tool === "WebSearch" ||
    op.tool === "WebFetch"
  ) {
    return RUNNING_READ_STALE_MS;
  }
  return RUNNING_TOOL_STALE_MS;
}

/** Parity with src/agent/sidecar.ts reapStaleSubagents. */
function reapStaleSubagents(operations, now) {
  return operations.filter((op) => {
    if (op.category === "tab") return now - op.since <= TAB_STALE_MS;
    if (isTaskPlaceholder(op)) return now - op.since <= SUBAGENT_STALE_MS;
    if (op.phase === "running" && now - op.since > runningStaleLimitMs(op)) return false;
    if (
      (op.phase === "thinking" || op.category === "thinking") &&
      now - op.since > THINKING_STALE_MS
    ) {
      return false;
    }
    return true;
  });
}

/** Exclusive lock so parallel hook processes do not lose subagentStart merges. */
function withSidecarLock(conversationId, fn) {
  const file = pathFor(conversationId);
  if (!file) return fn();
  try {
    mkdirSync(sessionsDir(), { recursive: true });
  } catch {
    // best-effort
  }
  const lockPath = `${file}.lock`;
  const deadline = Date.now() + 400;
  while (Date.now() < deadline) {
    try {
      writeFileSync(lockPath, String(process.pid), { flag: "wx" });
      try {
        return fn();
      } finally {
        try {
          rmSync(lockPath);
        } catch {
          // ignore
        }
      }
    } catch {
      // Reclaim locks left by a crashed hook process.
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 2000) {
          rmSync(lockPath);
          continue;
        }
      } catch {
        // lock gone or unreadable
      }
      const spinUntil = Date.now() + 5;
      while (Date.now() < spinUntil) {
        /* brief wait for the other writer */
      }
    }
  }
  // Fail open — presence must not block the agent.
  return fn();
}

/** Prefer type/target match; else drop the newest subagent. Never touches :main. */
function removeOneSubagent(operations, payload) {
  const subs = operations.filter((o) => o.kind === "subagent");
  if (subs.length === 0) return [...operations];
  const input = coerceInput(payload.tool_input);
  const hint =
    str(payload.subagent_type) ?? str(payload.task) ?? str(input?.subagent_type);
  const match = hint ? subs.filter((o) => o.target === hint || o.tool === hint) : [];
  const pool = match.length > 0 ? match : subs;
  const victim = pool.reduce((a, b) => (a.since >= b.since ? a : b));
  return operations.filter((o) => o.id !== victim.id);
}

/** Main tools share one id; never key by generation_id (stacks finished tools). */
function opId(conversationId, payload, tool) {
  const sub = subagentOpId(conversationId, payload);
  if (sub) return sub;
  const event = payload.hook_event_name;
  if (
    event === "beforeTabFileRead" ||
    event === "afterTabFileEdit" ||
    (tool && String(tool).toLowerCase().includes("tab"))
  ) {
    return `${conversationId}:tab`;
  }
  return `${conversationId}:main`;
}

function upsert(list, op) {
  return [...list.filter((o) => o.id !== op.id), op];
}

function pathFor(conversationId) {
  // Hash the raw id so distinct ids cannot collide after stripping punctuation,
  // and so all-punctuation ids still get a stable file (never silently skip writes).
  const digest = createHash("sha256").update(conversationId).digest("hex").slice(0, 32);
  return join(sessionsDir(), `${digest}.json`);
}

function read(conversationId) {
  try {
    const file = pathFor(conversationId);
    if (!file) return null;
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed?.version === SIDECAR_VERSION ? parsed : null;
  } catch {
    return null;
  }
}

function write(conversationId, sidecar) {
  try {
    const file = pathFor(conversationId);
    if (!file) return null;
    mkdirSync(sessionsDir(), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(sidecar), "utf8");
    renameSync(temp, file);
    return sidecar;
  } catch {
    return null;
  }
}

function remove(conversationId) {
  try {
    const file = pathFor(conversationId);
    if (file) rmSync(file, { force: true });
  } catch {
    // silent
  }
}

/**
 * Cursor on Windows often emits `/D:/Projects/foo`. Leave that on disk and
 * `path.resolve` becomes `D:\D:\Projects\foo`, so the extension never matches
 * the workspace. Strip the leading slash before the drive letter.
 */
function normalizeWindowsCwd(cwd) {
  if (!cwd) return null;
  if (process.platform !== "win32") return cwd;
  return cwd.replace(/^[/\\]([A-Za-z]:)/, "$1");
}

function str(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// Must run after all const bindings init — calling main() at the top of the
// module hits TDZ on PERMISSION_EVENTS / SUBAGENT_STALE_MS and every hook dies
// with exit 1, so Discord never sees Writes.
if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) main();

