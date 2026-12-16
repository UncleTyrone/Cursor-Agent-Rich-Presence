/**
 * Records SET_ACTIVITY calls with the same coalesce + dedupe rules as
 * DiscordClient, without talking to Discord. Injectable clock for scenarios.
 */

import type { Activity } from "../presence/build.js";
import { coalescePending, RATE_LIMIT_MS } from "../presence/coalesce.js";

function activityHash(activity: Activity | null): string {
  return activity === null ? "null" : JSON.stringify(activity);
}

export class MockDiscord {
  readonly sent: Array<{ at: number; activity: Activity | null }> = [];
  private lastSentAt = 0;
  private lastSentHash: string | undefined;
  private pending: Activity | null | undefined;
  private deferred: Activity | null | undefined;
  private flushAt: number | undefined;
  /** Simulates an in-flight RPC that has not resolved yet. */
  private inFlight = false;

  constructor(private nowFn: () => number = () => Date.now()) {}

  setNow(fn: () => number): void {
    this.nowFn = fn;
  }

  /** Mark send as still awaiting Discord (for overlap tests). */
  beginInFlight(): void {
    this.inFlight = true;
  }

  /** Resolve the in-flight send and drain deferred/pending like production. */
  endInFlight(now: number): void {
    this.inFlight = false;
    if (this.pending !== undefined || this.deferred !== undefined) {
      if (this.flushAt === undefined) this.flushAt = now;
      this.tick(now);
    }
  }

  setActivity(activity: Activity | null): void {
    const hash = activityHash(activity);
    if (hash === this.lastSentHash) {
      if (this.pending === undefined) {
        if (this.deferred !== undefined) this.deferred = undefined;
        return;
      }
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      if (this.flushAt === undefined) this.flushAt = this.lastSentAt + RATE_LIMIT_MS;
      return;
    }

    const now = this.nowFn();
    const elapsed = now - this.lastSentAt;
    if (this.inFlight || (this.lastSentAt !== 0 && elapsed < RATE_LIMIT_MS)) {
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      if (this.flushAt === undefined) this.flushAt = this.lastSentAt + RATE_LIMIT_MS;
      return;
    }

    if (this.pending !== undefined || this.deferred !== undefined) {
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      this.flushAt = now;
      this.tick(now);
      return;
    }

    this.commit(activity, now);
  }

  tick(now: number): void {
    if (this.inFlight) return;
    if (this.flushAt !== undefined && now >= this.flushAt && this.pending !== undefined) {
      const next = this.pending;
      this.pending = undefined;
      this.flushAt = undefined;
      this.commit(next, now);
      if (this.deferred !== undefined) {
        const follow = this.deferred;
        this.deferred = undefined;
        this.setActivity(follow);
      }
    } else if (
      this.flushAt !== undefined &&
      now >= this.flushAt &&
      this.pending === undefined &&
      this.deferred !== undefined
    ) {
      const follow = this.deferred;
      this.deferred = undefined;
      this.flushAt = undefined;
      this.commit(follow, now);
    }
  }

  private commit(activity: Activity | null, now: number): void {
    this.lastSentAt = now;
    this.lastSentHash = activityHash(activity);
    this.pending = undefined;
    this.flushAt = undefined;
    this.sent.push({ at: now, activity });
  }
}
