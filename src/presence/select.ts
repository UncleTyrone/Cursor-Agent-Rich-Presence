import type { ActivityKind, Config } from "../config.js";
import type { Snapshot } from "../state.js";
import { visibleOperations } from "./format.js";

/**
 * First predicate in `priority` order wins. Priority is config rather than
 * hardcoded so "I'd rather see my file than my agent" is a setting, not a fork.
 */
/**
 * Either signal counts. The sidecar is the richer one but needs the plugin;
 * `terminal.ts`'s boolean works for everyone else, and during the gap between
 * `claude` starting and its first hook firing.
 */
function isClaudeActive(snapshot: Snapshot): boolean {
  return snapshot.claudeLive !== null || snapshot.claudeCode.sessions > 0;
}

/**
 * Cursor Agent is active only from confirmed instrumentation (hooks live) or
 * from the heuristic fallback when hooks are not installed. Never from
 * "Cursor is open".
 *
 * `stop` leaves a thinking placeholder meaning "waiting for the user" — that
 * must not win Discord over editing, or the card says "thinking" whenever you
 * glance at Discord between turns / right after opening Cursor.
 */
export function isCursorAgentActive(snapshot: Snapshot, config: Config): boolean {
  if (!config.detectCursorAi) return false;
  const live = snapshot.cursorAgentLive;
  if (live !== null) {
    if (live.source === "heuristic") return true;
    const visible = visibleOperations(snapshot, config);
    // Real tool / shell / MCP work only — not Tab, not between-turn thinking.
    return visible.some(
      (op) => op.category !== "tab" && op.category !== "thinking" && op.phase !== "thinking",
    );
  }
  // Heuristic only when hooks are not the authority.
  if (snapshot.cursorHooksInstalled) return false;
  return snapshot.cursorAi.active;
}

export function select(snapshot: Snapshot, config: Config): ActivityKind {
  const idle = isIdle(snapshot, config);

  for (const kind of config.priority) {
    switch (kind) {
      case "claudeCode":
        if (config.detectClaudeCode && isClaudeActive(snapshot)) return "claudeCode";
        break;
      case "cursorAi":
        if (isCursorAgentActive(snapshot, config)) return "cursorAi";
        break;
      case "editing":
        // No file editor is fine — terminal-only work (typecheck, etc.) still
        // refreshes lastInputAt, and forcing Idle here made Discord's
        // coalesce park Idle on the card for the whole command.
        if (!idle) return "editing";
        break;
      case "idle":
        if (idle) return "idle";
        break;
    }
  }

  return "idle";
}

/**
 * Two independent timers. vscord conflates "window unfocused" with "idle", so
 * reading docs in a browser marks you idle — hence the separate, more forgiving
 * unfocused budget. Either timer alone is disabled with 0.
 */
function isIdle(snapshot: Snapshot, config: Config): boolean {
  // An agent working while you read Twitter is exactly the state worth showing.
  if (config.detectClaudeCode && isClaudeActive(snapshot)) return false;
  if (isCursorAgentActive(snapshot, config)) return false;

  const timeout = config.idleTimeoutSeconds;
  if (timeout <= 0) return false;

  const now = Date.now();
  const noInputFor = (now - snapshot.lastInputAt) / 1000;
  if (noInputFor > timeout) return true;

  if (snapshot.unfocusedSince !== null) {
    const unfocusedFor = (now - snapshot.unfocusedSince) / 1000;
    if (unfocusedFor > timeout * 2) return true;
  }

  return false;
}
