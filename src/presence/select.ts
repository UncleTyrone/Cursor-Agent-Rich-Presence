import type { ActivityKind, Config } from "../config.js";
import type { Snapshot } from "../state.js";
import { busyOperations } from "./format.js";

/**
 * First predicate in `priority` order wins. Priority is config rather than
 * hardcoded so "I'd rather see my file than my agent" is a setting, not a fork.
 *
 * Critical rule: only **busy** agents win. A Claude session that Stop'd into
 * idle "thinking", or a Cursor sidecar with no live ops, must not pin Discord
 * and must not block the other agent or editing.
 */

/**
 * Claude is busy only while a real tool is on the card (including the brief
 * hold after PostToolUse). Stop's between-turn `thinking` / null activity is
 * idle — otherwise a finished Claude chat steals priority from Cursor Agent
 * for up to IDE_STALE_MS (30m).
 *
 * Terminal detection (`claudeCode.sessions`) is the no-plugin fallback: a live
 * `claude` process counts as busy when we have no sidecar detail.
 */
export function isClaudeBusy(snapshot: Snapshot): boolean {
  const live = snapshot.claudeLive;
  if (live) {
    // Parallel Task agents each land in concurrent — any busy row wins.
    if (live.concurrent.length > 0) return true;
    const activity = live.activity;
    if (!activity) return false;
    // Real tool in flight (or held until PostToolUse flips to thinking).
    if (activity.tool != null) return true;
    // Mid-turn thinking / responding after a tool — still Claude's turn.
    // Stop clears activity to null so between-turn idle does not stick here.
    if (activity.verb === "thinking" || activity.verb === "responding") return true;
    return false;
  }
  return snapshot.claudeCode.sessions > 0;
}

/** @deprecated Use isClaudeBusy — kept name for older call sites/tests. */
export function isClaudeActive(snapshot: Snapshot): boolean {
  return isClaudeBusy(snapshot);
}

/**
 * Cursor Agent is busy from confirmed hooks (real tools or mid-turn thinking)
 * or the heuristic when hooks are absent.
 *
 * Task-only "delegating…" is not busy — those placeholders stick after spawn
 * and made Discord claim the agent was working while nothing was happening.
 * Mid-turn thinking counts. Between-turn idle does not (`stop` clears ops).
 */
export function isCursorAgentActive(snapshot: Snapshot, config: Config): boolean {
  if (!config.detectCursorAi) return false;
  const live = snapshot.cursorAgentLive;
  if (live !== null) {
    if (live.source === "heuristic") return true;
    // busyOperations: thinking always; other tools honor activity.* toggles.
    return busyOperations(snapshot, config).length > 0;
  }
  if (snapshot.cursorHooksInstalled) return false;
  return snapshot.cursorAi.active;
}

export function select(snapshot: Snapshot, config: Config): ActivityKind {
  const idle = isIdle(snapshot, config);
  // idleBehavior "ignore": keep editing/last non-idle kind instead of Idle card.
  const treatIdle = idle && config.idleBehavior !== "ignore";

  for (const kind of config.priority) {
    switch (kind) {
      case "claudeCode":
        if (config.detectClaudeCode && isClaudeBusy(snapshot)) return "claudeCode";
        break;
      case "cursorAi":
        if (isCursorAgentActive(snapshot, config)) return "cursorAi";
        break;
      case "editing":
        // No file editor is fine — terminal-only work (typecheck, etc.) still
        // refreshes lastInputAt, and forcing Idle here made Discord's
        // coalesce park Idle on the card for the whole command.
        // "ignore" also lands here when timers fire so Discord stays on editing.
        if (!treatIdle) return "editing";
        break;
      case "idle":
        if (treatIdle) return "idle";
        break;
    }
  }

  return treatIdle ? "idle" : "editing";
}

/**
 * Two independent timers. vscord conflates "window unfocused" with "idle", so
 * reading docs in a browser marks you idle — hence the separate, more forgiving
 * unfocused budget. Either timer alone is disabled with 0.
 */
function isIdle(snapshot: Snapshot, config: Config): boolean {
  // An agent working while you read Twitter is exactly the state worth showing.
  if (config.detectClaudeCode && isClaudeBusy(snapshot)) return false;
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
