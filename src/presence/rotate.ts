/**
 * Pick which concurrent agent operation Discord should headline.
 *
 * Discord accepts one activity card. Prefer high-impact work (writes, shells)
 * over background reads, then the freshest op in that tier. Equal-priority
 * peers that started together still rotate so true parallel writers share
 * airtime — but a stale Read never cycles in while a Write is live.
 */

import type { ActivityCategory } from "../agent/types.js";

export interface Rotatable {
  readonly id: string;
  readonly since: number;
  readonly category?: ActivityCategory;
  readonly tool?: string | null;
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
 * Highest priority tier wins; within that tier the newest op wins.
 * Rotation only among same-priority ops whose `since` values fall in the same
 * interval bucket (true parallel starts) — never across read vs write.
 */
export function focusOperation<T extends Rotatable>(
  operations: readonly T[],
  now: number,
    intervalMs: number = 3_000,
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

/** Discord `party.size` as [current, max]. Max is at least current. */
export function partySize(concurrent: number): [number, number] | undefined {
  if (concurrent <= 1) return undefined;
  return [concurrent, concurrent];
}
