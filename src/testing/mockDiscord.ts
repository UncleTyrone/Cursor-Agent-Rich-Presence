/**
 * Records SET_ACTIVITY calls with the same coalesce + dedupe rules as
 * DiscordClient, without talking to Discord. Injectable clock for scenarios.
 */

import type { Activity } from "../presence/build.js";
import { coalescePending, RATE_LIMIT_MS } from "../presence/coalesce.js";

export class MockDiscord {
  readonly sent: Array<{ at: number; activity: Activity | null }> = [];
  private lastSentAt = 0;
  private lastSentHash: string | undefined;
  private pending: Activity | null | undefined;
  private deferred: Activity | null | undefined;
  private flushAt: number | undefined;

  constructor(private nowFn: () => number = () => Date.now()) {}

  setNow(fn: () => number): void {
    this.nowFn = fn;
  }

  setActivity(activity: Activity | null): void {
    const hash = activity === null ? "null" : JSON.stringify(activity);
    if (hash === this.lastSentHash) return;

    const now = this.nowFn();
    const elapsed = now - this.lastSentAt;
    if (this.lastSentAt === 0 || elapsed >= RATE_LIMIT_MS) {
      this.commit(activity, now);
      return;
    }

    const merged = coalescePending({ pending: this.pending, deferred: this.deferred }, activity);
    this.pending = merged.pending;
    this.deferred = merged.deferred;
    if (this.flushAt === undefined) this.flushAt = this.lastSentAt + RATE_LIMIT_MS;
  }

  /** Advance the mock clock and flush if due. */
  tick(now: number): void {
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
    }
  }

  private commit(activity: Activity | null, now: number): void {
    const hash = activity === null ? "null" : JSON.stringify(activity);
    this.lastSentAt = now;
    this.lastSentHash = hash;
    this.pending = undefined;
    this.flushAt = undefined;
    this.sent.push({ at: now, activity });
  }
}
