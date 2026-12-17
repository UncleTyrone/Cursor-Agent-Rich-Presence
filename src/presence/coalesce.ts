import type { Activity } from "./build.js";
import { isPaceSleepDetails } from "./rotate.js";

/**
 * Discord still drops updates that arrive too fast. We coalesce — but "latest
 * wins" was wrong: a 200ms Write that finishes before the flush gets replaced
 * by Editing and never appears. Rank keeps the more interesting card until it
 * has been sent, then the deferred quieter state can follow.
 */
export const RATE_LIMIT_MS = 3_000;

/** Higher = more worth forcing through the coalesce window. */
export function activityRank(activity: Activity | null): number {
  if (activity === null) return 0;
  const details = (activity.details ?? "").toLowerCase();
  // Pace sleep is filler between tools — never latch over Write/real shells.
  if (isPaceSleepDetails(details)) return 8;
  // Agent/Claude tool lines use an em dash before the verb ("Cursor Agent — writing x").
  if (
    / — (writing|editing|running a command|reading|searching|looking for|using mcp|updating the plan|asking a question|using a skill|delegating(?: to a subagent)?)\b/.test(
      details,
    )
  ) {
    return 50;
  }
  if (/ — (thinking|responding|working)\b/.test(details)) return 40;
  if (details.startsWith("cursor agent") || details.startsWith("claude code")) return 30;
  if (details === "idle" || details.startsWith("idle")) return 5;
  // Plain user editing ("Editing file.ts"), not agent "— editing".
  if (details.startsWith("editing ")) return 10;
  return 15;
}

export interface CoalesceState {
  pending: Activity | null | undefined;
  /** Latest quieter state deferred while a higher-rank pending waits to flush. */
  deferred: Activity | null | undefined;
}

/** Quieter of two activities (lower rank wins). Prefer `preferred` on a tie. */
function quieter(
  a: Activity | null | undefined,
  b: Activity | null | undefined,
): Activity | null | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return activityRank(a) <= activityRank(b) ? a : b;
}

/** Merge a new activity into pending/deferred without losing short-lived tools. */
export function coalescePending(
  state: CoalesceState,
  next: Activity | null,
): CoalesceState {
  if (state.pending === undefined) {
    // Mid-flush: pending was cleared while deferred waits for send().then.
    // Never wipe that latch — merge next against it instead.
    if (state.deferred === undefined) {
      return { pending: next, deferred: undefined };
    }
    const deferredRank = activityRank(state.deferred);
    const nextRank = activityRank(next);
    if (nextRank > deferredRank) {
      return { pending: next, deferred: state.deferred };
    }
    // Same or quieter — update the follow-up the in-flight flush will drain.
    return { pending: undefined, deferred: next };
  }

  const pendingRank = activityRank(state.pending);
  const nextRank = activityRank(next);

  if (nextRank > pendingRank) {
    // Promote next; keep the quietest follow-up among old pending + deferred
    // (e.g. Thinking+Editing+Write must not drop Editing for Thinking).
    return { pending: next, deferred: quieter(state.pending, state.deferred) };
  }
  if (nextRank === pendingRank) {
    // Same tier — prefer the newest (e.g. Write file A → Write file B).
    return { pending: next, deferred: state.deferred };
  }
  // Quieter than pending — remember it for after the high-rank flush.
  return { pending: state.pending, deferred: next };
}
