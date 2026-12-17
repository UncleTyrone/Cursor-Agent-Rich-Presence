/**
 * Pick which concurrent agent operation Discord should headline.
 *
 * Discord accepts one activity card. Prefer high-impact work (writes, shells)
 * over background reads, then the freshest op in that tier. Equal-priority
 * peers that started together still rotate so true parallel writers share
 * airtime — but a stale Read never cycles in while a Write is live.
 *
 * Across rotation ticks, prefer a *different* status fingerprint than the
 * previous tick (verb + target). Pace `sleep` / `Start-Sleep` never enters
 * that pool while any real work is live — only headline them when every live
 * op is a pace sleep.
 */

import type { ActivityCategory } from "../agent/types.js";

export interface Rotatable {
  readonly id: string;
  readonly since: number;
  readonly category?: ActivityCategory;
  readonly tool?: string | null;
  readonly verb?: string | null;
  readonly target?: string | null;
}

/**
 * `sleep` / `Start-Sleep` targets (Claude Bash + Cursor Shell). Still shown when
 * nothing better is live — but never steal focus from Grep/Write/real shells,
 * including via fingerprint diversity rotation.
 */
export function isPaceSleepOp(op: Rotatable): boolean {
  const target = (op.target ?? "").trim().toLowerCase();
  if (!target) return false;
  return (
    target === "sleep" ||
    target.startsWith("sleep ") ||
    target === "start-sleep" ||
    target.startsWith("start-sleep ")
  );
}

/** True when Discord details are a pace sleep command (Cursor or Claude). */
export function isPaceSleepDetails(details: string): boolean {
  const m = details.match(/ — running a command (.+)$/i);
  if (!m?.[1]) return false;
  return isPaceSleepOp({ id: "", since: 0, target: m[1] });
}

/** Higher = more worth showing on the Discord card. */
export function operationPriority(op: Rotatable): number {
  const tool = (op.tool ?? "").toLowerCase();
  if (
    tool === "write" ||
    tool === "edit" ||
    tool === "strreplace" ||
    tool === "notebookedit" ||
    tool === "tabwrite"
  ) {
    return 50;
  }
  // Demote pace sleep only in rotation — still a live op, just not preferred.
  if ((tool === "shell" || tool === "bash" || op.category === "shell") && isPaceSleepOp(op)) {
    return 8;
  }
  if (tool === "shell" || tool === "bash") return 40;
  if (tool.startsWith("mcp:") || tool.startsWith("mcp")) return 40;

  switch (op.category) {
    case "write":
      return 50;
    case "shell":
    case "mcp":
      return 40;
    case "search":
      return 20;
    case "other":
      return 15;
    case "read":
      return 10;
    case "task":
      return 5;
    case "thinking":
      return 1;
    case "tab":
      return 0;
    default:
      break;
  }

  if (tool === "read" || tool === "tabread") return 10;
  if (tool === "grep" || tool === "glob" || tool === "websearch" || tool === "webfetch") {
    return 20;
  }
  if (tool === "task") return 5;
  return 15;
}

/**
 * What Discord actually shows for this op — used to skip duplicate headlines
 * when rotating (two "running a command sleep" rows look identical).
 */
export function statusFingerprint(op: Rotatable): string {
  const verb = (op.verb ?? "").trim().toLowerCase();
  const tool = (op.tool ?? "").trim().toLowerCase();
  const category = (op.category ?? "").trim().toLowerCase();
  const target = (op.target ?? "").trim().toLowerCase();
  const head = verb || tool || category || "working";
  return `${head}|${target}`;
}

/**
 * Highest priority tier wins; within that tier the newest op wins.
 * Rotation only among same-priority ops whose `since` values fall in the same
 * interval bucket (true parallel starts) — never across read vs write.
 */
function pickFocus<T extends Rotatable>(
  operations: readonly T[],
  now: number,
  intervalMs: number,
): T | null {
  if (operations.length === 0) return null;
  if (operations.length === 1) return operations[0]!;

  let best = -1;
  for (const op of operations) {
    const p = operationPriority(op);
    if (p > best) best = p;
  }

  const top = operations.filter((op) => operationPriority(op) === best);
  if (top.length === 1) return top[0]!;

  // Newest first; stable id tie-break.
  const ordered = [...top].sort((a, b) => {
    if (a.since !== b.since) return b.since - a.since;
    return a.id.localeCompare(b.id);
  });

  // Reads/search cycling through a stack looks like "random file every N seconds".
  // Always pin the freshest. Rotate only for high-impact parallel work.
  if (best < 40) return ordered[0]!;

  const newest = ordered[0]!.since;
  const peers = ordered.filter((op) => newest - op.since <= intervalMs);
  if (peers.length <= 1) return ordered[0]!;

  const step = Math.max(0, Math.floor(now / Math.max(1, intervalMs)));
  return peers[step % peers.length]!;
}

/**
 * Rotate focus, skipping statuses that match the previous tick whenever a
 * different verb/target is available among live ops.
 */
export function focusOperation<T extends Rotatable>(
  operations: readonly T[],
  now: number,
  intervalMs: number = 5_000,
): T | null {
  if (operations.length === 0) return null;

  // Drop pace sleeps whenever real work is also live — otherwise fingerprint
  // diversity rotates Write → sleep every interval (Cursor Shell + Claude Bash).
  const nonSleep = operations.filter((op) => !isPaceSleepOp(op));
  const ops = nonSleep.length > 0 ? nonSleep : operations;

  if (ops.length === 1) return ops[0]!;

  const interval = Math.max(1, intervalMs);
  const step = Math.max(0, Math.floor(now / interval));
  // Bound history: fingerprint cycles are short; full-day step loops are waste.
  const start = Math.max(0, step - Math.max(ops.length * 3, 12));

  let prevFp: string | null = null;
  let chosen: T | null = null;
  for (let s = start; s <= step; s++) {
    const t = s * interval;
    let pool: readonly T[] = ops;
    if (prevFp !== null) {
      const diverse = ops.filter((op) => statusFingerprint(op) !== prevFp);
      // All agents share one headline (e.g. every shell is `sleep`) → allow repeat.
      if (diverse.length > 0) pool = diverse;
    }
    chosen = pickFocus(pool, t, interval);
    prevFp = chosen ? statusFingerprint(chosen) : null;
  }
  return chosen;
}

/** Discord `party.size` as [current, max]. Max is at least current. */
export function partySize(concurrent: number): [number, number] | undefined {
  if (concurrent <= 1) return undefined;
  return [concurrent, concurrent];
}
