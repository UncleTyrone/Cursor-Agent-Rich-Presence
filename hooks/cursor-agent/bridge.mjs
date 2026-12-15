#!/usr/bin/env node
/**
 * Observe-only Cursor Agent bridge for cursor2discord.
 *
 * Reads hook JSON from stdin, merges a sanitized sidecar under
 * ~/.cursor/cursor2discord/agent-sessions/ (or CURSOR2DISCORD_STATE_DIR),
 * prints nothing, always exits 0. Never blocks or modifies tool input.
 *
 * Liveness: do not stamp process.ppid — Cursor's hook parent is the IDE or a
 * short-lived shell, not a session process. Sidecars use pid:null and the
 * extension reaps by updatedAt staleness.
 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { argv } from "node:process";
import { pathToFileURL } from "node:url";

const SIDECAR_VERSION = 1;
const SECRETISH =
  /(api[_-]?key|token|secret|password|passwd|authorization|bearer|sk-[a-z0-9]|AKIA[0-9A-Z])/i;

function stateRoot() {
  if (process.env.CURSOR2DISCORD_STATE_DIR) return process.env.CURSOR2DISCORD_STATE_DIR;
  return join(homedir(), ".cursor", "cursor2discord");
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
  Task: "delegating to a subagent",
  WebFetch: "reading the web",
  WebSearch: "searching the web",
  Grep: "searching",
  Glob: "looking for files",
  TodoWrite: "updating the plan",
};

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) main();

export { applyPayload, targetOf, categoryFor, redactIfSecret };

function main() {
  try {
    const payload = readStdin();
    if (!payload) return exitOk();
    applyPayload(payload);
  } catch {
    // Silent: never break the agent loop.
  }
  exitOk();
}

function exitOk() {
  process.exit(0);
}

function readStdin() {
  try {
    const raw = readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function applyPayload(payload) {
  const event = payload.hook_event_name;
  const conversationId = str(payload.conversation_id);
  if (!conversationId) return null;

  if (event === "sessionEnd") {
    remove(conversationId);
    return null;
  }

  const previous = read(conversationId);
  const now = Date.now();
  const cwd =
    str(payload.cwd) ??
    (Array.isArray(payload.workspace_roots) ? str(payload.workspace_roots[0]) : null) ??
    previous?.cwd ??
    null;
  const model = str(payload.model_id) ?? str(payload.model) ?? previous?.model ?? null;

  const base = {
    version: SIDECAR_VERSION,
    conversationId,
    // Never process.ppid — Cursor hook parents are not the agent session.
    pid: null,
    cwd,
    model,
    startedAt: previous?.startedAt ?? now,
    updatedAt: now,
    operations: previous?.operations ? [...previous.operations] : [],
  };

  if (event === "sessionStart") {
    return write(conversationId, { ...base, startedAt: now, operations: [] });
  }

  if (event === "stop" || event === "afterAgentThought") {
    const op = {
      id: `${conversationId}:main`,
      parentId: null,
      kind: "main",
      tool: null,
      verb: "thinking",
      target: null,
      phase: "thinking",
      since: now,
      model,
      category: "thinking",
    };
    const subs = base.operations.filter((o) => o.kind === "subagent");
    return write(conversationId, { ...base, operations: [...subs, op] });
  }

  if (
    event === "preToolUse" ||
    event === "beforeShellExecution" ||
    event === "beforeMCPExecution" ||
    event === "beforeReadFile" ||
    event === "subagentStart"
  ) {
    const op = startOp(payload, conversationId, model, now);
    if (!op) return write(conversationId, base);
    let ops = base.operations;
    if (op.kind === "main") {
      ops = ops.filter((o) => o.kind === "subagent");
    }
    return write(conversationId, { ...base, operations: upsert(ops, op) });
  }

  if (event === "postToolUseFailure") {
    const tool = str(payload.tool_name);
    const id = opId(conversationId, payload, tool);
    const existing = base.operations.find((o) => o.id === id);
    if (!existing) return write(conversationId, base);
    return write(conversationId, {
      ...base,
      operations: upsert(base.operations, { ...existing, phase: "failed", since: now }),
    });
  }

  if (event === "subagentStop") {
    const id = opId(conversationId, payload, str(payload.subagent_type) ?? "Task");
    return write(conversationId, {
      ...base,
      operations: base.operations.filter((o) => o.id !== id),
    });
  }

  // postToolUse / after* — hold last tool; only bump updatedAt
  return write(conversationId, base);
}

function startOp(payload, conversationId, model, now) {
  const event = payload.hook_event_name;
  let tool = str(payload.tool_name);
  if (!tool && event === "beforeShellExecution") tool = "Shell";
  if (!tool && event === "subagentStart") tool = "Task";
  if (!tool && event === "beforeReadFile") tool = "Read";
  if (!tool) return null;

  const isSub =
    event === "subagentStart" || payload.is_parallel_worker === true || Boolean(payload.subagent_id);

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
  if (file) return redactIfSecret(basename(file));

  if (tool === "Task" || payload.hook_event_name === "subagentStart") {
    return redactIfSecret(str(payload.subagent_type) ?? str(input?.subagent_type));
  }

  if (String(tool).startsWith("MCP:")) return redactIfSecret(String(tool).slice(4));

  if (tool === "Grep" || tool === "Glob") {
    const scope = str(input?.path);
    return scope ? redactIfSecret(basename(scope)) : null;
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

function categoryFor(tool, event) {
  if (event === "afterAgentThought" || event === "stop") return "thinking";
  const t = String(tool).toLowerCase();
  if (t.startsWith("mcp")) return "mcp";
  if (t === "shell" || t === "bash") return "shell";
  if (t === "read") return "read";
  if (t === "write" || t === "edit" || t === "streplace" || t === "notebookedit") return "write";
  if (t === "grep" || t === "glob" || t === "websearch" || t === "webfetch") return "search";
  if (t === "task") return "task";
  if (t.includes("tab")) return "tab";
  return "other";
}

function bashTarget(command) {
  if (!command) return null;
  const tokens = command.trim().split(/\s+/);
  while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
  const binary = tokens[0] ? basename(tokens[0]) : null;
  if (!binary || !/^[a-z0-9._-]+$/i.test(binary)) return null;
  const second = tokens[1];
  return second && /^[a-z][a-z0-9-]*$/i.test(second) ? `${binary} ${second}` : binary;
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

/** Main tools share one id; never key by generation_id (stacks finished tools). */
function opId(conversationId, payload, _tool) {
  if (payload.subagent_id) return `${conversationId}:sub:${payload.subagent_id}`;
  return `${conversationId}:main`;
}

function upsert(list, op) {
  return [...list.filter((o) => o.id !== op.id), op];
}

function pathFor(conversationId) {
  const safe = conversationId.replace(/[^A-Za-z0-9_-]/g, "");
  return safe ? join(sessionsDir(), `${safe}.json`) : null;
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

function str(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}
