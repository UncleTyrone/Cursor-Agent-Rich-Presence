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

/** Busy if primary activity or any per-agent / per-tool operation is live. */
export function isClaudeSidecarBusy(s: ClaudeSidecarLike): boolean {
  if (isClaudeActivityBusy(s.activity)) return true;
  const raw = s.operations;
  if (!raw || typeof raw !== "object") return false;
  return Object.values(raw).some(
    (o) => !!o && typeof o.verb === "string" && isClaudeActivityBusy(o),
  );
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
  // Parent may have null activity while Task agent ops are still live.
  const busyRooted = rooted.filter((s) => isClaudeSidecarBusy(s));
  if (busyRooted.length === 0) return rooted;

  const rootedPids = new Set(
    busyRooted
      .map((s) => s.pid)
      .filter((p): p is number => typeof p === "number"),
  );
  // Panel hooks never stamp a pid — empty set means IDE party, not "no orphans".
  const ideParty = rootedPids.size === 0;
  const anchor = Math.max(...busyRooted.map((s) => s.updatedAt));
  const spawnAnchor = Math.max(...busyRooted.map((s) => s.startedAt));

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
  folder: string | undefined,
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

/** Expand one sidecar into Discord concurrent rows (multi-op or legacy single activity). */
export function concurrentFromSidecar(s: ClaudeSidecarLike): ClaudeConcurrentActivity[] {
  const raw = s.operations;
  if (raw && typeof raw === "object") {
    const list = Object.values(raw).filter(
      (o): o is ClaudeSidecarOperation => !!o && typeof o.id === "string" && typeof o.verb === "string",
    );
    const busy = list.filter(isOpBusy);
    const agents = busy.filter((o) => o.kind === "agent");
    const tasks = busy.filter((o) => o.kind !== "agent" && isTaskDelegatingOp(o));
    // THE BUG: `agents.length > 0 ? agents : list` dropped pending Task rows the
    // moment the first subagent hooked → Discord flapped 3→1/2 while Claude UI
    // still showed 3 agents (same class of bug as Cursor before partyCount).
    let party: ClaudeSidecarOperation[];
    if (agents.length === 0) {
      party = busy;
    } else if (tasks.length > agents.length) {
      party = tasks;
    } else {
      party = agents;
    }
    if (party.length > 0) {
      return party.map((o) => ({
        sessionId: `${s.sessionId}:${o.id}`,
        tool: o.tool,
        verb: o.verb,
        target: o.target,
        since: o.since || s.updatedAt,
      }));
    }
  }
  if (!isClaudeActivityBusy(s.activity)) return [];
  const a = s.activity!;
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

  const concurrent: ClaudeConcurrentActivity[] = pool.flatMap(concurrentFromSidecar);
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

  return {
    sessionId: meta.sessionId,
    startedAt: meta.startedAt,
    sessionTitle: meta.sessionTitle,
    model: meta.model,
    activity: focused
      ? { tool: focused.tool, verb: focused.verb, target: focused.target, since: focused.since }
      : idlePrimary.activity
        ? {
            tool: idlePrimary.activity.tool,
            verb: idlePrimary.activity.verb,
            target: idlePrimary.activity.target,
            since: idlePrimary.activity.since,
          }
        : null,
    tokens: meta.tokens,
    concurrent,
  };
}

/** @internal test helper — path check used by orphan adoption docs. */
export function claudeCwdInFolder(cwd: string | null | undefined, folder: string): boolean {
  return belongsTo(cwd, folder);
}
