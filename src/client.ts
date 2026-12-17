import * as vscode from "vscode";
import { Client } from "@xhayper/discord-rpc";
import type { Activity } from "./presence/build.js";
import { padShortImageTexts, stripActivityImages } from "./presence/activityImages.js";
import { coalescePending, RATE_LIMIT_MS } from "./presence/coalesce.js";
import { log } from "./log.js";

export type ConnectionState = "connecting" | "connected" | "disconnected";

export { padShortImageTexts, stripActivityImages } from "./presence/activityImages.js";

/**
 * Coalesce SET_ACTIVITY. Discord historically ignored updates faster than
 * ~1/15s; we use a shorter floor and latch high-rank activities so a brief
 * Write is not overwritten by Editing before the flush. See SPEC.md §Rate limiting.
 */
const MAX_BACKOFF_MS = 60_000;

function activityHash(activity: Activity | null): string {
  return activity === null ? "null" : JSON.stringify(activity);
}

export class DiscordClient implements vscode.Disposable {
  private client: Client | undefined;
  private state: ConnectionState = "disconnected";
  private applicationId: string | undefined;

  private lastSentAt = 0;
  private lastSentHash: string | undefined;
  private pending: Activity | null | undefined;
  private deferred: Activity | null | undefined;
  private flushTimer: NodeJS.Timeout | undefined;
  /** True while await setActivity/clearActivity — blocks a second concurrent send. */
  private inFlight = false;

  private backoffAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private disposed = false;
  /**
   * Serializes connect/disconnect. applyEnablement void-fires both; without a
   * queue, connect could see state===connected during disconnect's inFlight
   * wait, openSocket would no-op, then disconnect would tear down and leave
   * applicationId set with no socket and no reconnect timer.
   */
  private opChain: Promise<void> = Promise.resolve();

  private readonly emitter = new vscode.EventEmitter<ConnectionState>();
  readonly onStateChange = this.emitter.event;

  get connectionState(): ConnectionState {
    return this.state;
  }

  private enqueueOp(fn: () => Promise<void>): Promise<void> {
    const run = this.opChain.then(fn, fn);
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async connect(applicationId: string): Promise<void> {
    return this.enqueueOp(() => this.connectLocked(applicationId));
  }

  private async connectLocked(applicationId: string): Promise<void> {
    if (this.disposed) return;
    // Changing applicationId while connected used to no-op in openSocket
    // (already connected) — Discord kept the old app until manual reconnect.
    if (
      this.applicationId !== undefined &&
      this.applicationId !== applicationId &&
      (this.state === "connected" || this.state === "connecting")
    ) {
      // Locked path — do not enqueue disconnect (would deadlock on opChain).
      await this.disconnectLocked();
    }
    this.applicationId = applicationId;
    await this.openSocket();
  }

  private async openSocket(): Promise<void> {
    if (this.disposed || !this.applicationId) return;
    if (this.state === "connected" || this.state === "connecting") return;

    this.setState("connecting");
    const client = new Client({ clientId: this.applicationId });
    this.client = client;

    client.on("disconnected", () => this.handleDrop("socket closed"));

    try {
      await client.login();
      if (this.disposed) {
        await client.destroy().catch(() => undefined);
        return;
      }
      this.backoffAttempt = 0;
      this.setState("connected");
      log.info(`connected to Discord as application ${this.applicationId}`);

      // Payloads built while disconnected are still the truth — send them now.
      if (this.pending !== undefined || this.deferred !== undefined) {
        this.flushPending();
      }
    } catch (error) {
      this.handleDrop(error instanceof Error ? error.message : String(error));
    }
  }

  /** Throttled, coalesced, deduped. `null` clears the presence. */
  setActivity(activity: Activity | null): void {
    if (this.disposed) return;

    const hash = activityHash(activity);
    if (hash === this.lastSentHash) {
      // Identical to what Discord already shows — normally drop (stops debounce
      // spam). Exceptions while a latch is open:
      // - pending set: coalesce return-to-editing behind the Write
      // - mid-flush (pending cleared, deferred set): same-hash reaffirmation of
      //   the in-flight tool means the tool is still live — drop deferred so
      //   we do not flip to Editing while Write is still active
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
      this.ensureFlushScheduled();
      return;
    }

    if (this.state !== "connected") {
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      return;
    }

    // In-flight RPC or still inside the rate window → coalesce, never overlap sends.
    const elapsed = Date.now() - this.lastSentAt;
    if (this.inFlight || elapsed < RATE_LIMIT_MS) {
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      this.ensureFlushScheduled();
      return;
    }

    if (this.pending !== undefined || this.deferred !== undefined) {
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      this.flushPending();
      return;
    }

    void this.send(activity);
  }

  private ensureFlushScheduled(): void {
    if (this.state !== "connected" || this.flushTimer) return;
    if (this.pending === undefined && this.deferred === undefined) return;
    if (this.inFlight) return;
    const elapsed = Date.now() - this.lastSentAt;
    this.flushTimer = setTimeout(
      () => this.flushPending(),
      Math.max(0, RATE_LIMIT_MS - elapsed),
    );
  }

  private flushPending(): void {
    this.flushTimer = undefined;
    if (this.inFlight) {
      this.ensureFlushScheduled();
      return;
    }
    if (this.pending === undefined) {
      if (this.deferred === undefined) return;
      const follow = this.deferred;
      this.deferred = undefined;
      void this.send(follow);
      return;
    }
    const next = this.pending;
    this.pending = undefined;
    void this.send(next).then(() => {
      if (this.disposed) return;
      if (this.deferred === undefined) return;
      const follow = this.deferred;
      this.deferred = undefined;
      this.setActivity(follow);
    });
  }

  private async send(activity: Activity | null): Promise<void> {
    const client = this.client;
    if (!client || this.state !== "connected") {
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      return;
    }

    if (this.inFlight) {
      const merged = coalescePending(
        { pending: this.pending, deferred: this.deferred },
        activity,
      );
      this.pending = merged.pending;
      this.deferred = merged.deferred;
      return;
    }

    this.inFlight = true;
    this.lastSentAt = Date.now();
    this.lastSentHash = activityHash(activity);

    try {
      if (activity === null) {
        await client.user?.clearActivity();
        log.debug("presence cleared");
      } else {
        await this.setActivityOrFallback(client, activity);
      }
    } catch (error) {
      // Payload rejection (bad image URL, etc.) must NOT tear down the IPC
      // socket — the old disconnect-on-reject path wiped the card mid-Write
      // and left Discord with no presence until reconnect backoff finished.
      this.lastSentHash = undefined;
      log.warn(
        `presence send failed (keeping connection): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      this.inFlight = false;
      if (
        !this.disposed &&
        this.state === "connected" &&
        (this.pending !== undefined || this.deferred !== undefined)
      ) {
        this.ensureFlushScheduled();
      }
    }
  }

  /**
   * Discord rejects 1-char small_text/large_text and sometimes rejects asset
   * URLs. Prefer fixing hover text (keeps the language badge) before stripping
   * images — stripping was wiping the badge entirely on "C" / short labels.
   */
  private async setActivityOrFallback(
    client: Client,
    activity: Activity,
  ): Promise<void> {
    try {
      await client.user?.setActivity(activity as never);
      log.debug(`presence set: ${activity.details ?? ""} / ${activity.state ?? ""}`);
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      log.warn(
        `presence set failed (${msg}); small_text=${JSON.stringify(activity.smallImageText)} large_text=${JSON.stringify(activity.largeImageText)}`,
      );
      const padded = padShortImageTexts(activity);
      if (activityHash(padded) !== activityHash(activity)) {
        try {
          await client.user?.setActivity(padded as never);
          this.lastSentHash = activityHash(padded);
          log.warn(`retried with padded image text`);
          return;
        } catch {
          // fall through
        }
      }
      // Last chance before wiping the badge: force a known-safe hover label.
      const safeText: Activity = {
        ...activity,
        smallImageText: activity.smallImageKey ? "Lang" : activity.smallImageText,
        largeImageText: activity.largeImageKey
          ? activity.largeImageText && activity.largeImageText.trim().length >= 2
            ? activity.largeImageText
            : "Cursor"
          : activity.largeImageText,
      };
      if (activityHash(safeText) !== activityHash(activity)) {
        try {
          await client.user?.setActivity(safeText as never);
          this.lastSentHash = activityHash(safeText);
          log.warn(`retried with safe image text`);
          return;
        } catch {
          // fall through to strip images
        }
      }
      const stripped = stripActivityImages(activity);
      if (activityHash(stripped) === activityHash(activity)) throw error;
      log.warn(`retrying without images`);
      await client.user?.setActivity(stripped as never);
      this.lastSentHash = activityHash(stripped);
      log.debug(
        `presence set without images: ${stripped.details ?? ""} / ${stripped.state ?? ""}`,
      );
    }
  }

  private handleDrop(reason: string): void {
    if (this.disposed) return;
    // Intentional disconnect() clears applicationId first — do not tear down
    // again or schedule reconnect from a late setActivity rejection.
    if (!this.applicationId) return;

    const wasConnected = this.state === "connected";
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.inFlight = false;
    this.teardownSocket();
    this.setState("disconnected");
    // Clear rate-limit clock too — after reconnect Discord's card is gone and
    // a stale lastSentAt would delay the restore for up to RATE_LIMIT_MS.
    this.lastSentHash = undefined;
    this.lastSentAt = 0;

    if (wasConnected) log.warn(`disconnected from Discord: ${reason}`);
    else log.debug(`connect failed: ${reason}`);

    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer || !this.applicationId) return;

    const base = Math.min(MAX_BACKOFF_MS, 2 ** this.backoffAttempt * 1000);
    const jitter = base * (Math.random() * 0.4 - 0.2);
    const delay = Math.round(base + jitter);
    this.backoffAttempt++;

    log.debug(`reconnecting in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      // Queue behind any in-flight disconnect/connect from enablement toggles.
      void this.enqueueOp(async () => {
        if (this.disposed || !this.applicationId) return;
        await this.openSocket();
      });
    }, delay);
  }

  private teardownSocket(): void {
    const client = this.client;
    this.client = undefined;
    if (!client) return;
    client.removeAllListeners();
    void client.destroy().catch(() => undefined);
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    this.emitter.fire(next);
  }

  async clearNow(): Promise<void> {
    if (this.state !== "connected") return;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.pending = undefined;
    this.deferred = undefined;
    // Wait out any in-flight SET_ACTIVITY so clear is not coalesced-and-lost
    // when shutdown dispose() runs immediately after.
    const deadline = Date.now() + RATE_LIMIT_MS + 1_000;
    while (this.inFlight && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    this.inFlight = false;
    await this.send(null);
  }

  async disconnect(): Promise<void> {
    return this.enqueueOp(() => this.disconnectLocked());
  }

  private async disconnectLocked(): Promise<void> {
    this.clearTimers();
    // Drop applicationId before waiting/teardown so a late setActivity reject
    // cannot scheduleReconnect after disable / ignored workspace / leadership loss.
    this.applicationId = undefined;
    // Wait out in-flight RPC (parity with clearNow) so its catch does not race.
    const deadline = Date.now() + RATE_LIMIT_MS + 1_000;
    while (this.inFlight && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    this.inFlight = false;
    this.teardownSocket();
    this.pending = undefined;
    this.deferred = undefined;
    this.lastSentHash = undefined;
    // Same as handleDrop: Discord drops the card on teardown; a stale clock
    // delays the first presence after reconnect / toggle / appId change.
    this.lastSentAt = 0;
    this.setState("disconnected");
  }

  private clearTimers(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.flushTimer = undefined;
    this.reconnectTimer = undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.teardownSocket();
    this.emitter.dispose();
  }
}
