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
import { TOOL_HOLD_MS } from "../presence/toolHold.js";
import type { ClaudeConcurrentActivity, ClaudeLiveState } from "../state.js";

export type WorkspaceFolderArg = string | readonly string[] | undefined;

/** Null-cwd Task agents must update near a busy rooted sibling — not IDE_STALE alone. */
export const CLAUDE_ORPHAN_CLUSTER_MS = 15_000;

export interface ClaudeSidecarOperation {
  readonly id: string;
  readonly kind?: "agent" | "tool";
  readonly tool: string | null;
  readonly verb: string;
  readonly target: string | null;
  readonly since: number;
}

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
  /**
   * Per-agent / per-tool_use rows from the bridge. Parallel Task agents share
   * one session file — without this, Discord always saw a single activity.
   */
  readonly operations?: Readonly<Record<string, ClaudeSidecarOperation>>;
}

export function isClaudeActivityBusy(
  activity: { tool: string | null; verb: string } | null | undefined,
): boolean {
  if (!activity) return false;
  if (activity.tool != null) return true;
  return activity.verb === "thinking" || activity.verb === "responding";
}

/**
 * Busy if primary activity or a real agent/tool op is live.
 * Leftover Task "delegating…" rows alone are NOT busy — those stuck Discord
 * on 3 agents after workers finished.
 */
export function isClaudeSidecarBusy(s: ClaudeSidecarLike): boolean {
  if (isClaudeActivityBusy(s.activity)) return true;
  const busy = busyOps(s);
  if (busy.some((o) => o.kind === "agent")) return true;
  if (busy.some((o) => !isTaskDelegatingOp(o))) return true;
  return false;
}

function isTaskDelegatingOp(o: ClaudeSidecarOperation): boolean {
  return (
    o.tool === "Task" ||
    o.tool === "Agent" ||
    o.verb === "delegating to a subagent"
  );
}

/**
 * Keep rooted workspace sessions. Null-cwd busy orphans (Claude Task agents)
 * are adopted when:
 * - CLI: they share a `pid` with a busy rooted session, or
 * - IDE: every busy rooted session is pid-less (panel stamps `pid: null`), the
 *   orphan is also pid-less, and no *other* project's busy rooted sidecar is
 *   updating in the same window (ambiguous kinship).
 *
 * THE BUG: IDE parents always have `pid: null`, so the old shared-pid-only
 * path returned rooted alone → Discord said "1 agent" while Claude UI had 3.
 */
export function filterClaudeSidecarsForWorkspace(
  sidecars: readonly ClaudeSidecarLike[],
  folder: WorkspaceFolderArg,
  locks: readonly IdeLock[],
  now: number,
  staleMs: number,
): ClaudeSidecarLike[] {
  const folders = !folder ? [] : typeof folder === "string" ? [folder] : [...folder];
  const live = sidecars.filter((s) =>
    isClaudeSidecarLive(s, now, staleMs, locks, folders[0]),
  );
  if (folders.length === 0) return [];

  const rooted = live.filter((s) => sidecarBelongsToWorkspace(s.cwd, folders, locks));
  if (rooted.length === 0) return [];

  const rootedIds = new Set(rooted.map((s) => s.sessionId));
  // Parent may be idle (Stop cleared activity) while Task orphans still work —
  // still adopt them. Old code required busyRooted and dropped the whole party.
  const busyRooted = rooted.filter((s) => isClaudeSidecarBusy(s));
  const parentFresh =
    now - Math.max(...rooted.map((s) => s.updatedAt)) <= CLAUDE_ORPHAN_CLUSTER_MS;
  // Stale idle rooted session must not adopt unrelated null-cwd tasks.
  if (busyRooted.length === 0 && !parentFresh) return rooted;

  const anchorPool = busyRooted.length > 0 ? busyRooted : rooted;
  const rootedPids = new Set(
    anchorPool
      .map((s) => s.pid)
      .filter((p): p is number => typeof p === "number"),
  );
  // Panel hooks never stamp a pid — empty set means IDE party, not "no orphans".
  const ideParty = rootedPids.size === 0;
  const anchor = Math.max(...anchorPool.map((s) => s.updatedAt));
  const spawnAnchor = Math.max(...anchorPool.map((s) => s.startedAt));

  const orphanBusy = live.filter((s) => {
    if (rootedIds.has(s.sessionId) || s.cwd) return false;
    if (!isClaudeSidecarBusy(s)) return false;
    // updatedAt skew OR co-spawned startedAt (between-tool sleeps used to drop
    // quiet orphans → Discord flapped 3→1/2 like Cursor before partyCount).
    const freshEnough =
      Math.abs(anchor - s.updatedAt) <= CLAUDE_ORPHAN_CLUSTER_MS ||
      Math.abs(spawnAnchor - s.startedAt) <= CLAUDE_ORPHAN_CLUSTER_MS;
    if (!freshEnough) return false;

    if (typeof s.pid === "number" && rootedPids.has(s.pid)) return true;

    // IDE Task agents: no pid to share with the panel parent.
    if (!ideParty || typeof s.pid === "number") return false;
    const foreignBusyRooted = live.some(
      (o) =>
        !rootedIds.has(o.sessionId) &&
        !!o.cwd &&
        isClaudeSidecarBusy(o) &&
        Math.abs(o.updatedAt - s.updatedAt) <= CLAUDE_ORPHAN_CLUSTER_MS,
    );
    return !foreignBusyRooted;
  });
  return [...rooted, ...orphanBusy];
}

/** Card metadata comes from rooted sessions — not from a short-lived Task orphan. */
function metaFromPool(
  pool: readonly ClaudeSidecarLike[],
  folder: WorkspaceFolderArg,
  locks: readonly IdeLock[],
): {
  sessionId: string;
  startedAt: number;
  sessionTitle: string | null;
  model: string | null;
  tokens: ClaudeLiveState["tokens"];
} {
  const rooted = pool.filter((s) => sidecarBelongsToWorkspace(s.cwd, folder, locks));
  const metaPool = rooted.length > 0 ? rooted : pool;
  const byFresh = (a: ClaudeSidecarLike, b: ClaudeSidecarLike) => b.updatedAt - a.updatedAt;
  const titleSrc = [...metaPool].filter((s) => s.sessionTitle).sort(byFresh)[0];
  const tokensSrc = [...metaPool].filter((s) => s.tokens).sort(byFresh)[0];
  const modelSrc = [...metaPool].filter((s) => s.model).sort(byFresh)[0];
  const earliest = [...metaPool].sort((a, b) => a.startedAt - b.startedAt)[0]!;
  return {
    sessionId: titleSrc?.sessionId ?? tokensSrc?.sessionId ?? earliest.sessionId,
    startedAt: Math.min(...metaPool.map((s) => s.startedAt)),
    sessionTitle: titleSrc?.sessionTitle ?? null,
    model: modelSrc?.model ?? earliest.model,
    tokens: tokensSrc?.tokens ?? null,
  };
}

function isOpBusy(op: { tool: string | null; verb: string }): boolean {
  return isClaudeActivityBusy(op);
}

function busyOps(s: ClaudeSidecarLike): ClaudeSidecarOperation[] {
  const raw = s.operations;
  if (!raw || typeof raw !== "object") return [];
  return Object.values(raw).filter(
    (o): o is ClaudeSidecarOperation =>
      !!o && typeof o.id === "string" && typeof o.verb === "string" && isOpBusy(o),
  );
}

/**
 * How many parallel slots this sidecar represents.
 * While agents are live: max(agents, Task placeholders) so mid-spawn stays at N.
 * After agents are gone: ignore leftover Task "delegating…" rows (return to editing).
 */
export function claudeSidecarPartySlots(s: ClaudeSidecarLike): number {
  const busy = busyOps(s);
  const agents = busy.filter((o) => o.kind === "agent").length;
  const tasks = busy.filter((o) => o.kind !== "agent" && isTaskDelegatingOp(o)).length;
  const other = busy.filter((o) => o.kind !== "agent" && !isTaskDelegatingOp(o)).length;
  if (agents > 0) return Math.max(agents, tasks);
  // Mid-spawn: parent still busy and only Task rows exist so far.
  if (tasks > 0 && isClaudeActivityBusy(s.activity)) return tasks;
  if (other > 0) return other;
  return isClaudeActivityBusy(s.activity) ? 1 : 0;
}

/**
 * PostToolUse keeps short-tool *activity* for Discord coalesce but removes the
 * op (see bridge). Once the op is gone and TOOL_HOLD_MS has elapsed since the
 * tool started, flip to thinking.
 *
 * Clock is `activity.since`, not `updatedAt` — token-tier statusline merges bump
 * updatedAt and would otherwise pin "writing …" for the whole model reply.
 * An in-flight tool still has its op row, so statusline cannot expire it early.
 */
function expireShortToolActivity(
  s: ClaudeSidecarLike,
  now: number,
): ClaudeSidecarLike["activity"] {
  const a = s.activity;
  if (!a || a.tool == null) return a;
  if (a.tool === "Bash" || a.tool === "Shell") return a;
  const since = a.since ?? s.updatedAt;
  if (now - since <= TOOL_HOLD_MS) return a;

  const matchingOp = busyOps(s).some(
    (o) => o.kind !== "agent" && !isTaskDelegatingOp(o) && o.tool === a.tool,
  );
  if (matchingOp) return a;
  return { tool: null, verb: "thinking", target: null, since: now };
}

/**
 * Short-tool ops are removed on PostToolUse (and cleared on the next PreToolUse).
 * Never map leftovers to thinking — that inflated party size for one sequential turn.
 */
function expireShortToolOps(
  s: ClaudeSidecarLike,
  _now: number,
): ClaudeSidecarOperation[] {
  return busyOps(s);
}

/** Expand one sidecar into Discord focus/rotation rows (not party size). */
export function concurrentFromSidecar(
  s: ClaudeSidecarLike,
  now: number = Date.now(),
): ClaudeConcurrentActivity[] {
  const activity = expireShortToolActivity(s, now);
  const busy = expireShortToolOps(s, now).filter((o) => isOpBusy(o));
  if (busy.length > 0) {
    const agents = busy.filter((o) => o.kind === "agent");
    const tasks = busy.filter((o) => o.kind !== "agent" && isTaskDelegatingOp(o));
    const other = busy.filter((o) => o.kind !== "agent" && !isTaskDelegatingOp(o));
    // Prefer agents; Task placeholders only while still spawning (activity busy).
    const focus =
      agents.length > 0
        ? agents
        : tasks.length > 0 && isClaudeActivityBusy(activity)
          ? tasks
          : other;
    if (focus.length > 0) {
      return focus.map((o) => ({
        sessionId: `${s.sessionId}:${o.id}`,
        tool: o.tool,
        verb: o.verb,
        target: o.target,
        since: o.since || s.updatedAt,
      }));
    }
  }
  if (!isClaudeActivityBusy(activity)) return [];
  const a = activity!;
  return [
    {
      sessionId: s.sessionId,
      tool: a.tool,
      verb: a.verb,
      target: a.target,
      since: a.since || s.updatedAt,
    },
  ];
}

/**
 * Stable party size for the workspace pool.
 * A "rich" sidecar (2+ slots from Task/agent ops) owns the count so we do not
 * double-count parent ops + null-cwd orphan files. Otherwise count busy sidecars.
 */
export function claudePoolPartyCount(pool: readonly ClaudeSidecarLike[]): number {
  if (pool.length === 0) return 0;
  const slots = pool.map(claudeSidecarPartySlots);
  const maxSlots = Math.max(0, ...slots);
  const busySidecars = pool.filter((s) => isClaudeSidecarBusy(s)).length;
  if (maxSlots >= 2) return maxSlots;
  return Math.max(maxSlots, busySidecars);
}

/** Merge all busy Claude sessions into one live state for Discord party/ops. */
export function mergeClaudeLive(
  sidecars: readonly ClaudeSidecarLike[],
  folder: WorkspaceFolderArg,
  locks: readonly IdeLock[],
  now: number,
  staleMs: number,
): ClaudeLiveState | null {
  const pool = filterClaudeSidecarsForWorkspace(sidecars, folder, locks, now, staleMs);
  if (pool.length === 0) return null;

  const concurrent: ClaudeConcurrentActivity[] = pool.flatMap((s) =>
    concurrentFromSidecar(s, now),
  );
  const partyCount = claudePoolPartyCount(pool);
  if (
    concurrent.length === 0 &&
    pool.every((s) => !s.activity && (!s.operations || Object.keys(s.operations).length === 0))
  ) {
    // Idle rooted only — still surface the session so Stop→editing can clear later,
    // but with empty concurrent so isClaudeBusy does not stick on IDE_STALE alone.
  }

  // Focused activity = freshest busy (rotation applied in format via focusOperation).
  const focused = concurrent.length > 0
    ? [...concurrent].sort((a, b) => b.since - a.since)[0]!
    : null;

  const meta = metaFromPool(pool, folder, locks);
  const idlePrimary = [...pool].sort((a, b) => b.updatedAt - a.updatedAt)[0]!;
  const idleActivity = expireShortToolActivity(idlePrimary, now);

  return {
    sessionId: meta.sessionId,
    startedAt: meta.startedAt,
    sessionTitle: meta.sessionTitle,
    model: meta.model,
    activity: focused
      ? { tool: focused.tool, verb: focused.verb, target: focused.target, since: focused.since }
      : idleActivity
        ? {
            tool: idleActivity.tool,
            verb: idleActivity.verb,
            target: idleActivity.target,
            since: idleActivity.since,
          }
        : null,
    tokens: meta.tokens,
    concurrent,
    partyCount,
  };
}

/** @internal test helper — path check used by orphan adoption docs. */
export function claudeCwdInFolder(cwd: string | null | undefined, folder: string): boolean {
  return belongsTo(cwd, folder);
}
