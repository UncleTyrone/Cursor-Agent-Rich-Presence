/**
 * Short tools can finish before Discord's coalesce window. Holding the last
 * headline tool helps — BUT only for the immediate end of THAT tool.
 *
 * The bug we hit in production: Write latched a hold, then Grep ran and finished
 * inside the debounce window (sidecar = thinking only). Hold kept replaying
 * "writing a-write.ts" over the search. Second search worked once the hold
 * expired. Never resurrect a hold whose tool.since is older than the thinking
 * that replaced a *later* tool.
 */

import { isTaskPlaceholder, type AgentOperation } from "../agent/types.js";
import { RATE_LIMIT_MS } from "./coalesce.js";

export const TOOL_HOLD_MS = RATE_LIMIT_MS;

/**
 * Thinking within this of held.since = same tool just ended.
 * Keep tight: Write→Grep→thinking often finishes well under 500ms, and a wider
 * window resurrected the Write over the Grep we already missed.
 */
export const SAME_TOOL_THINKING_MS = 150;

export interface ToolHold {
  readonly ops: readonly AgentOperation[];
  readonly until: number;
}

export function isHeadlineTool(op: AgentOperation): boolean {
  if (isTaskPlaceholder(op) || op.category === "tab") return false;
  if (op.phase === "thinking" || op.category === "thinking") return false;
  // Shell/Bash/MCP already end via after* / postToolUse → thinking. Holding
  // them resurrects "running a command …" for every short echo/pwd/Esc that
  // finishes inside SAME_TOOL_THINKING_MS — undoing that end path.
  if (op.category === "shell" || op.category === "mcp") return false;
  if (op.tool === "Shell" || op.tool === "Bash") return false;
  if (op.tool != null && /^mcp:/i.test(op.tool)) return false;
  return true;
}

/**
 * Remember real tools when present; while only thinking remains and the hold
 * is still live *for that same tool*, prefer the held tools for presence.
 */
export function applyToolHold(
  operations: readonly AgentOperation[],
  hold: ToolHold | null,
  now: number,
): { operations: readonly AgentOperation[]; hold: ToolHold | null } {
  if (operations.length === 0) {
    return { operations, hold: null };
  }

  const tools = operations.filter(isHeadlineTool);
  if (tools.length > 0) {
    return {
      operations,
      hold: { ops: tools, until: now + TOOL_HOLD_MS },
    };
  }

  const thinkingOps = operations.filter(
    (o) => o.phase === "thinking" || o.category === "thinking",
  );
  const thinkingOnly =
    thinkingOps.length > 0 &&
    operations.every(
      (o) =>
        o.phase === "thinking" ||
        o.category === "thinking" ||
        o.kind === "subagent" ||
        o.category === "tab",
    );

  if (hold && now < hold.until && hold.ops.length > 0 && thinkingOnly) {
    const heldSince = Math.max(...hold.ops.map((o) => o.since));
    const thinkSince = Math.min(...thinkingOps.map((o) => o.since));
    // Thinking stamped well after the held tool ⇒ an intervening Grep/Read
    // already finished and we missed it. Do not resurrect the stale Write.
    if (thinkSince - heldSince > SAME_TOOL_THINKING_MS) {
      return { operations, hold: null };
    }

    const extras = operations.filter(
      (o) => o.kind === "subagent" || o.category === "tab",
    );
    const extraIds = new Set(extras.map((o) => o.id));
    const kept = hold.ops.filter((o) => !extraIds.has(o.id));
    return { operations: [...kept, ...extras], hold };
  }

  return { operations, hold: null };
}
