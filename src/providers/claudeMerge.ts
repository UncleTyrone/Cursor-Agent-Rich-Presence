/**
 * Claude Code parallel agents each write their own session sidecar.
 * Picking only the freshest one made Discord always show a single activity
 * ("running a command sleep") while the UI had 3 agents — no party, no ops.
 */

import { belongsTo } from "../util/paths.js";
import {
  isClaudeSidecarLive,
  sidecarBelongsToWorkspace,
  type IdeLock,
} from "../util/claudeIde.js";
import type { ClaudeConcurrentActivity, ClaudeLiveState } from "../state.js";

export interface ClaudeSidecarLike {
  readonly version: number;
  readonly sessionId: string;
  readonly pid: number | null;
  readonly cwd: string | null;
  readonly runtime?: string | null;
  readonly sessionTitle: string | null;
  readonly model: string | null;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly activity: {
    tool: string | null;
    verb: string;
    target: string | null;
    since: number;
  } | null;
  readonly tokens: { input: number; output: number; usedPercentage: number } | null;
}

export function isClaudeActivityBusy(
  activity: { tool: string | null; verb: string } | null | undefined,
): boolean {
  if (!activity) return false;
  if (activity.tool != null) return true;
  return activity.verb === "thinking" || activity.verb === "responding";
}

/**
 * Keep rooted workspace sessions, plus null-cwd busy orphans while any rooted
 * session exists (Claude Task agents often omit cwd).
 */
export function filterClaudeSidecarsForWorkspace(
  sidecars: readonly ClaudeSidecarLike[],
  folder: string | undefined,
  locks: readonly IdeLock[],
  now: number,
  staleMs: number,
): ClaudeSidecarLike[] {
  const live = sidecars.filter((s) => isClaudeSidecarLive(s, now, staleMs, locks, folder));
  if (!folder) return [];

  const rooted = live.filter((s) => sidecarBelongsToWorkspace(s.cwd, folder, locks));
  if (rooted.length === 0) return [];

  const rootedIds = new Set(rooted.map((s) => s.sessionId));
  const orphanBusy = live.filter(
    (s) =>
      !rootedIds.has(s.sessionId) &&
      !s.cwd &&
      isClaudeActivityBusy(s.activity),
  );
  return [...rooted, ...orphanBusy];
}

/** Merge all busy Claude sessions into one live state for Discord party/ops. */
export function mergeClaudeLive(
  sidecars: readonly ClaudeSidecarLike[],
  folder: string | undefined,
  locks: readonly IdeLock[],
  now: number,
  staleMs: number,
): ClaudeLiveState | null {
  const pool = filterClaudeSidecarsForWorkspace(sidecars, folder, locks, now, staleMs);
  if (pool.length === 0) return null;

  const busy = pool.filter((s) => isClaudeActivityBusy(s.activity));
  const primary =
    (busy.length > 0
      ? [...busy].sort((a, b) => b.updatedAt - a.updatedAt)[0]
      : [...pool].sort((a, b) => b.updatedAt - a.updatedAt)[0]) ?? null;
  if (!primary) return null;

  const concurrent: ClaudeConcurrentActivity[] = busy.map((s) => {
    const a = s.activity!;
    return {
      sessionId: s.sessionId,
      tool: a.tool,
      verb: a.verb,
      target: a.target,
      since: a.since || s.updatedAt,
    };
  });

  // Focused activity = freshest busy (rotation applied in format via focusOperation).
  const focused = concurrent.length > 0
    ? [...concurrent].sort((a, b) => b.since - a.since)[0]!
    : null;

  return {
    sessionId: primary.sessionId,
    startedAt: primary.startedAt,
    sessionTitle: primary.sessionTitle,
    model: primary.model,
    activity: focused
      ? { tool: focused.tool, verb: focused.verb, target: focused.target, since: focused.since }
      : primary.activity
        ? {
            tool: primary.activity.tool,
            verb: primary.activity.verb,
            target: primary.activity.target,
            since: primary.activity.since,
          }
        : null,
    tokens: primary.tokens,
    concurrent,
  };
}

/** @internal test helper — path check used by orphan adoption docs. */
export function claudeCwdInFolder(cwd: string | null | undefined, folder: string): boolean {
  return belongsTo(cwd, folder);
}
