import * as vscode from "vscode";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Config } from "../config.js";
import type { ClaudeLiveState, Store } from "../state.js";
import { debounce } from "../util/throttle.js";
import { readIdeLocks } from "../util/claudeIde.js";
import {
  applyClaudePartyLatch,
  mergeClaudeLive,
  type ClaudePartyLatch,
  type ClaudeSidecarLike,
} from "./claudeMerge.js";
import { log } from "../log.js";

/**
 * Reads the sidecar files written by the Cursor Ultimate Rich Presence Claude Code plugin.
 *
 * This provider only ever reads. Installing and removing the plugin is done
 * through Claude Code's own commands, so there is no configuration here to
 * write, back up, or repair.
 *
 * Covers both the CLI (`claude` in a terminal) and the Claude Code VS Code /
 * Cursor panel — the bridge stamps an IDE lock pid for panel sessions so we
 * do not reap them as dead hook parents.
 *
 * Parallel Claude agents each get a session file. We merge all busy ones for
 * Discord party/ops — picking only the freshest hid every other agent.
 *
 * Supersedes `terminal.ts` when a sidecar matches the active workspace;
 * `terminal.ts` remains the fallback for anyone without the plugin.
 */

const SIDECAR_VERSION = 1;
const DEBOUNCE_MS = 250;
const SWEEP_MS = 10_000;
/**
 * Fallback reaping age for ambiguous legacy sidecars. Explicit CLI sessions
 * reap when `pid` dies; explicit IDE sessions use `IDE_STALE_MS` (30m) so a
 * missed SessionEnd cannot pin Discord on Claude for hours.
 */
const STALE_MS = 6 * 60 * 60 * 1000;

function sessionsDir(): string {
  return path.join(os.homedir(), ".claude", "cursor-ultimate-rich-presence", "sessions");
}

export class ClaudeSessionProvider implements vscode.Disposable {
  private readonly dir = sessionsDir();
  private readonly disposables: vscode.Disposable[] = [];
  private watcher: fs.FSWatcher | undefined;
  private sweepTimer: NodeJS.Timeout | undefined;
  private partyLatch: ClaudePartyLatch | null = null;
  /** Last non-null live snapshot — held through brief empty merges. */
  private lastLive: ClaudeLiveState | null = null;
  private readonly refresh = debounce<void>(() => this.scan(), DEBOUNCE_MS);

  constructor(
    private readonly store: Store,
    private config: Config,
  ) {
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.scan()),
      vscode.window.onDidChangeActiveTextEditor(() => this.scan()),
    );

    this.start();
  }

  updateConfig(config: Config): void {
    const wasEnabled = this.config.claudeCode.liveActivity;
    this.config = config;

    if (wasEnabled && !config.claudeCode.liveActivity) {
      this.stop();
      this.partyLatch = null;
      this.lastLive = null;
      this.store.patch({ claudeLive: null });
      this.store.flush();
    } else if (!wasEnabled && config.claudeCode.liveActivity) {
      this.start();
    }
  }

  private start(): void {
    if (!this.config.claudeCode.liveActivity || this.sweepTimer) return;

    this.openWatcher();
    this.sweepTimer = setInterval(() => this.scan(), SWEEP_MS);
    this.scan();
  }

  /** fs.watch can fail transiently — keep the sweep and retry on the next scan. */
  private openWatcher(): void {
    if (this.watcher) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.watcher = fs.watch(this.dir, () => this.refresh());
      this.watcher.on("error", (error) => {
        log.debug(`sidecar watch failed: ${String(error)}`);
        try {
          this.watcher?.close();
        } catch {
          // ignore
        }
        this.watcher = undefined;
      });
    } catch (error) {
      log.debug(`could not watch ${this.dir}: ${String(error)}`);
    }
  }

  private stop(): void {
    this.refresh.cancel();
    this.watcher?.close();
    this.watcher = undefined;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    this.partyLatch = null;
    this.lastLive = null;
  }

  private scan(): void {
    if (!this.config.claudeCode.liveActivity) return;
    this.openWatcher();

    const folder = this.workspacePath();
    const now = Date.now();
    const locks = readIdeLocks();
    const merged = mergeClaudeLive(this.readAll(), folder, locks, now, STALE_MS);
    const latchKey = folder ?? merged?.sessionId ?? "claude";

    if (!merged) {
      // THE BUG: clearing latch + live on a single empty scan forced Discord to
      // recount 1→2→3 when sidecars reappeared. Hold the peak through the dip.
      const held = applyClaudePartyLatch(latchKey, 0, now, this.partyLatch);
      this.partyLatch = held.latch;
      if (held.latch && this.lastLive) {
        this.store.patch({
          claudeLive: { ...this.lastLive, partyCount: held.count },
        });
        this.store.flush();
        return;
      }
      this.lastLive = null;
      this.store.patch({ claudeLive: null });
      this.store.flush();
      return;
    }

    const held = applyClaudePartyLatch(
      latchKey,
      merged.partyCount,
      now,
      this.partyLatch,
    );
    this.partyLatch = held.latch;
    const live = { ...merged, partyCount: held.count };
    this.lastLive = live;
    this.store.patch({ claudeLive: live });
    this.store.flush();
  }

  private readAll(): ClaudeSidecarLike[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return [];
    }

    const out: ClaudeSidecarLike[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")) as ClaudeSidecarLike;
        if (parsed?.version !== SIDECAR_VERSION) continue;
        if (typeof parsed.sessionId !== "string") continue;
        out.push(parsed);
      } catch {
        // Half-written or corrupt; the next event will bring a good one.
      }
    }
    return out;
  }

  private workspacePath(): string | undefined {
    const uri = vscode.window.activeTextEditor?.document.uri;
    if (uri) {
      const owner = vscode.workspace.getWorkspaceFolder(uri);
      if (owner) return owner.uri.fsPath;
    }
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  dispose(): void {
    this.stop();
    for (const disposable of this.disposables) disposable.dispose();
  }
}
