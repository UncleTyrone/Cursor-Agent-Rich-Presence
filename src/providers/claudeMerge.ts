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
/**
 * How long a *lower* raw party count must persist before Discord accepts the
 * drop. Sidecar rewrites / half-reads briefly show 1 while 3 agents still run
 * (3→1→3 flap). Real wrap-up stays low past this window → 3→2→1 is allowed.
 */
export const CLAUDE_PARTY_DIP_MS = 5_000;

/** High-water latch so mid-run dips do not shrink Discord party size. */
export interface ClaudePartyLatch {
  readonly key: string;
  readonly count: number;
  readonly pending: number | null;
  readonly pendingSince: number;
}

/**
 * Hold the peak party size through transient dips (including raw 0 / null
 * merges). Only release after a sustained lower count — never instant-clear
 * on a single empty scan (that caused 3→1→2→3 recounts).
 */
export function applyClaudePartyLatch(
  key: string,
  raw: number,
  now: number,
  prev: ClaudePartyLatch | null,
  dipMs: number = CLAUDE_PARTY_DIP_MS,
): { count: number; latch: ClaudePartyLatch | null } {
  if (!prev || prev.key !== key) {
    if (raw <= 0) return { count: 0, latch: null };
    return {
      count: raw,
      latch: { key, count: raw, pending: null, pendingSince: 0 },
    };
  }

  if (raw >= prev.count && raw > 0) {
    return {
      count: raw,
      latch: { key, count: raw, pending: null, pendingSince: 0 },
    };
  }

  // raw < peak (including 0) — hold peak until the dip is sustained.
  const pendingSince = prev.pending === raw ? prev.pendingSince : now;
  if (now - pendingSince < dipMs) {
    return {
      count: prev.count,
      latch: { key, count: prev.count, pending: raw, pendingSince },
    };
  }

  if (raw <= 0) return { count: 0, latch: null };
  return {
    count: raw,
    latch: { key, count: raw, pending: null, pendingSince: 0 },
  };
}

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
 * Task placeholders stay for the whole run — party = max(agents, tasks) so
 * Discord never drops 3→2 when the third agent is still only a Task row
 * (or 2 agents have hooked and one Task remains).
 */
export function claudeSidecarPartySlots(s: ClaudeSidecarLike): number {
  const busy = busyOps(s);
  if (busy.length > 0) {
    const agents = busy.filter((o) => o.kind === "agent").length;
    const tasks = busy.filter((o) => o.kind !== "agent" && isTaskDelegatingOp(o)).length;
    if (agents > 0 || tasks > 0) return Math.max(agents, tasks);
    return busy.length;
  }
  return isClaudeActivityBusy(s.activity) ? 1 : 0;
}

/** Expand one sidecar into Discord focus/rotation rows (not party size). */
export function concurrentFromSidecar(s: ClaudeSidecarLike): ClaudeConcurrentActivity[] {
  const busy = busyOps(s);
  if (busy.length > 0) {
    const agents = busy.filter((o) => o.kind === "agent");
    // Focus/rotation prefers real agent rows; party size uses claudeSidecarPartySlots.
    const focus = agents.length > 0 ? agents : busy;
    return focus.map((o) => ({
      sessionId: `${s.sessionId}:${o.id}`,
      tool: o.tool,
      verb: o.verb,
      target: o.target,
      since: o.since || s.updatedAt,
    }));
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
  folder: string | undefined,
  locks: readonly IdeLock[],
  now: number,
  staleMs: number,
): ClaudeLiveState | null {
  const pool = filterClaudeSidecarsForWorkspace(sidecars, folder, locks, now, staleMs);
  if (pool.length === 0) return null;

  const concurrent: ClaudeConcurrentActivity[] = pool.flatMap(concurrentFromSidecar);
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
    partyCount,
  };
}

/** @internal test helper — path check used by orphan adoption docs. */
export function claudeCwdInFolder(cwd: string | null | undefined, folder: string): boolean {
  return belongsTo(cwd, folder);
}
