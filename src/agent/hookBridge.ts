/**
 * Pure Cursor Agent hook → sidecar fragment logic for unit tests and the CLI
 * harness. Production Cursor installs `hooks/cursor-agent/bridge.mjs` (keep
 * behavior in parity with that file — tests here do not cover the installed hook).
 */

import { basename, displayFileTarget, redactIfSecret, safeCommandFragment } from "../util/sanitize.js";
import { isTaskPlaceholder, reapStaleSubagents } from "./sidecar.js";
import {
  type AgentOperation,
  type AgentSidecarLike,
  categoryForTool,
  verbForTool,
} from "./hookBridgeTypes.js";

export type { AgentOperation, AgentSidecarLike } from "./hookBridgeTypes.js";
export { categoryForTool, verbForTool } from "./hookBridgeTypes.js";

interface HookPayload {
  readonly hook_event_name?: string;
  readonly conversation_id?: string;
  readonly generation_id?: string;
  readonly model?: string;
  readonly model_id?: string;
  readonly workspace_roots?: string[];
  readonly cwd?: string;
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly command?: string;
  readonly file_path?: string;
  readonly subagent_type?: string;
  readonly subagent_id?: string;
  readonly task?: string;
  readonly parent_conversation_id?: string;
  readonly is_parallel_worker?: boolean;
}

/**
 * Apply one hook event to a sidecar. Returns `"delete"` for sessionEnd.
 *
 * `pid` defaults to null: Cursor's hook parent is not a stable session process
 * (unlike Claude Code), so liveness is based on `updatedAt` staleness instead.
 */
export function applyHookEvent(
  previous: AgentSidecarLike | null,
  payload: HookPayload,
  now: number = Date.now(),
  pid: number | null = null,
): AgentSidecarLike | "delete" | null {
  const event = payload.hook_event_name;
  if (!event) return null;

  const conversationId =
    str(payload.conversation_id) ?? previous?.conversationId ?? null;
  if (!conversationId) return null;

  if (event === "sessionEnd") return "delete";

  const cwd =
    str(payload.cwd) ??
    (Array.isArray(payload.workspace_roots) ? str(payload.workspace_roots[0]) : null) ??
    previous?.cwd ??
    null;
  const model = str(payload.model_id) ?? str(payload.model) ?? previous?.model ?? null;
  const rawParent = str(payload.parent_conversation_id);
  const parentConversationId =
    rawParent && rawParent !== conversationId
      ? rawParent
      : previous?.parentConversationId && previous.parentConversationId !== conversationId
        ? previous.parentConversationId
        : null;

  const base: AgentSidecarLike = {
    version: 1,
    conversationId,
    parentConversationId,
    // Never inherit a stale/wrong pid from a previous buggy write; only keep an
    // explicitly passed pid (tests) or leave null for updatedAt-based liveness.
    pid: pid ?? null,
    cwd,
    model,
    startedAt: previous?.startedAt ?? now,
    updatedAt: now,
    operations: reapStaleSubagents(previous?.operations ? [...previous.operations] : [], now),
  };

  if (event === "sessionStart") {
    return { ...base, startedAt: now, operations: [], model };
  }

  // Thought / response text — show thinking|responding on :main.
  // If a headline tool is still fresh, keep it: wiping to thinking here is what
  // made Grep invisible while toolHold kept replaying an older Write.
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
      return base;
    }
    const verb = event === "afterAgentResponse" ? "responding" : "thinking";
    const op = midTurnThinking(mainId, null, model, now, verb, prev);
    const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
    return { ...base, operations: upsertOp(ops, op) };
  }

  if (event === "stop") {
    // Turn ended → waiting for the user. Empty ops so Discord shows editing,
    // not a stuck "Cursor Agent — thinking" between turns.
    return { ...base, operations: [] };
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
    const op = operationFromStart(payload, conversationId, model, now);
    if (!op) return base;
    // A new main-agent tool replaces the previous main op (stable id).
    // Subagents upsert by their own id and can run in parallel.
    let ops = base.operations;
    if (op.category === "tab") {
      // Tab must not wipe :main Agent tools.
      ops = base.operations;
    } else if (op.kind === "main") {
      ops = ops.filter((o) => o.kind === "subagent" || o.category === "tab");
    } else {
      // subagentStart follows Task preToolUse — drop the parent Task spawn row
      // so party size counts workers only.
      ops = ops.filter((o) => !(o.kind === "main" && o.tool === "Task"));
    }
    return { ...base, operations: upsertOp(ops, op) };
  }

  if (event === "afterFileEdit") {
    // Cursor often signals edits here (sometimes without a useful preToolUse).
    // Record a write/edit op — do not wipe to thinking.
    const file =
      str(payload.file_path) ??
      str(coerceInput(payload.tool_input)?.file_path) ??
      str(coerceInput(payload.tool_input)?.path);
    const tool = str(payload.tool_name) ?? "Write";
    const op: AgentOperation = {
      id: `${conversationId}:main`,
      parentId: null,
      kind: "main",
      tool,
      verb: verbForTool(tool),
      target: file ? displayFileTarget(basename(file)) : null,
      phase: "running",
      since: now,
      model,
      category: categoryForTool(tool, event),
    };
    const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
    return { ...base, operations: upsertOp(ops, op) };
  }

  if (event === "afterShellExecution" || event === "afterMCPExecution") {
    // Match production hooks/cursor-agent/bridge.mjs — Shell/MCP finished or
    // cancelled must not stick as phase:running until the long shell TTL.
    return endLongRunningTool(base, conversationId, payload, model, now);
  }

  if (event === "postToolUse") {
    const tool = str(payload.tool_name);
    // Same cancel/finish path for Shell/Bash/MCP when Cursor skips afterShell*.
    // Short tools keep the verb for Discord coalesce (toolHold on the reader).
    if (
      tool === "Shell" ||
      tool === "Bash" ||
      (tool != null && /^mcp:/i.test(tool))
    ) {
      return endLongRunningTool(base, conversationId, payload, model, now);
    }
    return base;
  }

  if (event === "postToolUseFailure") {
    // Failed tool → mid-turn thinking (still the agent's turn).
    const sub = subagentOpId(conversationId, payload);
    if (sub) {
      return {
        ...base,
        operations: upsertOp(base.operations, midTurnThinking(sub, `${conversationId}:main`, model, now)),
      };
    }
    const thinking = midTurnThinking(`${conversationId}:main`, null, model, now);
    const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
    return { ...base, operations: upsertOp(ops, thinking) };
  }

  if (event === "subagentStop") {
    // Never fall back to `:main` — missing subagent_id would wipe the parent op.
    const id = subagentOpId(conversationId, payload);
    if (id) return { ...base, operations: base.operations.filter((o) => o.id !== id) };
    // Cursor often omits subagent_id on stop — retire one worker safely.
    return { ...base, operations: removeOneSubagent(base.operations, payload) };
  }

  return base;
}

/** Prefer type/target match; else drop the newest subagent. Never touches :main. */
function removeOneSubagent(
  operations: readonly AgentOperation[],
  payload: HookPayload,
): AgentOperation[] {
  const subs = operations.filter((o) => o.kind === "subagent");
  if (subs.length === 0) return [...operations];
  const hint =
    str(payload.subagent_type) ??
    str(payload.task) ??
    str(coerceInput(payload.tool_input)?.subagent_type);
  const match = hint ? subs.filter((o) => o.target === hint || o.tool === hint) : [];
  const victim = (match.length > 0 ? match : subs).reduce((a, b) =>
    a.since >= b.since ? a : b,
  );
  return operations.filter((o) => o.id !== victim.id);
}

function operationFromStart(
  payload: HookPayload,
  conversationId: string,
  model: string | null,
  now: number,
): AgentOperation | null {
  const event = payload.hook_event_name ?? "";
  let tool =
    str(payload.tool_name) ??
    (event === "beforeShellExecution" ? "Shell" : null) ??
    (event === "subagentStart" ? "Task" : null) ??
    (event === "beforeTabFileRead" ? "TabRead" : null) ??
    (event === "afterTabFileEdit" ? "TabWrite" : null);
  if (
    tool &&
    (event === "beforeMCPExecution" ||
      event === "afterMCPExecution" ||
      /^mcp:/i.test(tool))
  ) {
    if (!/^mcp:/i.test(tool)) tool = `MCP:${tool}`;
    else tool = `MCP:${tool.slice(4)}`;
  }
  if (!tool && event !== "beforeReadFile") return null;

  const resolvedTool = tool ?? "Read";
  const target = targetFromPayload(payload, resolvedTool);
  // Only mark subagent when we have a distinct sanitized id — otherwise
  // is_parallel_worker / bare subagentStart would write kind:subagent at :main
  // and overwrite the real main tool row.
  const isSub = sanitizeSubagentId(payload.subagent_id) !== null;

  return {
    id: opId(conversationId, payload, resolvedTool),
    parentId: isSub ? `${conversationId}:main` : null,
    kind: isSub ? "subagent" : "main",
    tool: resolvedTool,
    verb: verbForTool(resolvedTool),
    target,
    phase: "running",
    since: now,
    model,
    category: categoryForTool(resolvedTool, event),
  };
}

function targetFromPayload(payload: HookPayload, tool: string): string | null {
  const input = coerceInput(payload.tool_input);

  if (tool === "Shell" || tool === "Bash" || payload.hook_event_name === "beforeShellExecution") {
    return safeCommandFragment(str(payload.command) ?? str(input?.command));
  }

  const file =
    str(payload.file_path) ??
    str(input?.file_path) ??
    str(input?.notebook_path) ??
    str(input?.path);
  // Match hooks/cursor-agent/bridge.mjs — basename first, then humanize.
  if (file) return displayFileTarget(basename(file));

  if (tool === "Task" || payload.hook_event_name === "subagentStart") {
    return redactIfSecret(str(payload.subagent_type) ?? str(input?.subagent_type));
  }

  if (tool.startsWith("MCP:") || tool.startsWith("mcp:")) {
    return redactIfSecret(tool.replace(/^MCP:/i, ""));
  }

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

function coerceInput(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  if (typeof value === "object") return value as Record<string, unknown>;
  return null;
}

/** Strip control characters Cursor has emitted inside subagent ids. */
export function sanitizeSubagentId(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const cleaned = value.replace(/[\r\n\0]/g, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function subagentOpId(conversationId: string, payload: HookPayload): string | null {
  const sub = sanitizeSubagentId(payload.subagent_id);
  return sub ? `${conversationId}:sub:${sub}` : null;
}

/**
 * Main-agent tools share one stable id so sequential tools replace each other.
 * `generation_id` must not appear in the id — it would stack finished tools as
 * fake parallel ops. Subagents keep distinct ids via sanitized `subagent_id`.
 */
function opId(conversationId: string, payload: HookPayload, tool: string | null): string {
  const sub = subagentOpId(conversationId, payload);
  if (sub) return sub;
  const event = payload.hook_event_name ?? "";
  if (
    event === "beforeTabFileRead" ||
    event === "afterTabFileEdit" ||
    (tool && tool.toLowerCase().includes("tab"))
  ) {
    return `${conversationId}:tab`;
  }
  return `${conversationId}:main`;
}

/** Shell/MCP ended — flip to mid-turn thinking (parity with installed bridge). */
function endLongRunningTool(
  base: AgentSidecarLike,
  conversationId: string,
  payload: HookPayload,
  model: string | null,
  now: number,
): AgentSidecarLike {
  const sub = subagentOpId(conversationId, payload);
  if (sub) {
    return {
      ...base,
      operations: upsertOp(
        base.operations.filter((o) => o.id !== sub),
        midTurnThinking(sub, `${conversationId}:main`, model, now),
      ),
    };
  }
  const thinking = midTurnThinking(`${conversationId}:main`, null, model, now);
  const ops = base.operations.filter((o) => o.kind === "subagent" || o.category === "tab");
  return { ...base, operations: upsertOp(ops, thinking) };
}

function midTurnThinking(
  id: string,
  parentId: string | null,
  model: string | null,
  now: number,
  verb: string = "thinking",
  previous?: AgentOperation,
): AgentOperation {
  // Preserve since across thought chunks so Discord's elapsed timer and activity
  // hash stay stable while details/state are unchanged.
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

function upsertOp(list: readonly AgentOperation[], op: AgentOperation): AgentOperation[] {
  return [...list.filter((o) => o.id !== op.id), op];
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
