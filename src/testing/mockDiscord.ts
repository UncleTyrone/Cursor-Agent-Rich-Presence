/**
 * Records SET_ACTIVITY calls with the same 15s coalesce + dedupe rules as
 * DiscordClient, without talking to Discord. Injectable clock for scenarios.
 */

import type { Activity } from "../presence/build.js";

const RATE_LIMIT_MS = 15_000;

export class MockDiscord {
  readonly sent: Array<{ at: number; activity: Activity | null }> = [];
  private lastSentAt = 0;
  private lastSentHash: string | undefined;
  private pending: Activity | null | undefined;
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

    this.pending = activity;
    if (this.flushAt === undefined) this.flushAt = this.lastSentAt + RATE_LIMIT_MS;
  }

  /** Advance the mock clock and flush if due. */
  tick(now: number): void {
    if (this.flushAt !== undefined && now >= this.flushAt && this.pending !== undefined) {
      const next = this.pending;
      this.pending = undefined;
      this.flushAt = undefined;
      this.commit(next, now);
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
