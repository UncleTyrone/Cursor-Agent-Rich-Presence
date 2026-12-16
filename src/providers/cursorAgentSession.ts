import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Config } from "../config.js";
import type { Store } from "../state.js";
import { hooksLiveEnabled } from "../agent/hooksLive.js";
import {
  agentSessionsDir,
  isAgentSidecarLive,
  mergeLiveSidecars,
  readAgentSidecars,
  sidecarToLive,
} from "../agent/sidecar.js";
import { belongsTo } from "../util/paths.js";
import { debounce } from "../util/throttle.js";
import { log } from "../log.js";

/**
 * Watches Cursor Agent sidecars written by the observe-only hooks bridge.
 * Mirrors ClaudeSessionProvider: read-only, workspace-scoped, pid-reaped.
 *
 * Sidecars stay authoritative while the setting is on *or* our hooks remain in
 * hooks.json (failed uninstall). Only clear live/files once hooks are gone so
 * a failed disable write cannot blank presence while heuristic stays suppressed.
 */

const DEBOUNCE_MS = 250;
const SWEEP_MS = 10_000;

export class CursorAgentSessionProvider implements vscode.Disposable {
  private readonly dir: string;
  private readonly disposables: vscode.Disposable[] = [];
  private watcher: fs.FSWatcher | undefined;
  private sweepTimer: NodeJS.Timeout | undefined;
  private readonly refresh = debounce<void>(() => this.scan(), DEBOUNCE_MS);

  constructor(
    private readonly store: Store,
    private config: Config,
    dirOverride?: string,
  ) {
    this.dir = dirOverride ?? agentSessionsDir();
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.scan()),
      vscode.window.onDidChangeActiveTextEditor(() => this.scan()),
    );
    this.start();
  }

  updateConfig(config: Config): void {
    // Use sweep presence — not hooksLiveEnabled(oldConfig, store) — because
    // reconfigure installs hooks first and flips cursorHooksInstalled before we
    // run, which would make wasActive true and skip start() on enable.
    // Sweep (not fs.watch) is the durable "active" flag; watch can flap on error.
    const wasActive = this.sweepTimer !== undefined;
    this.config = config;
    const nowActive = this.liveEnabled();
    if (wasActive && !nowActive) {
      this.stop();
      this.clearSidecarFiles();
      this.store.patch({ cursorAgentLive: null });
      this.store.flush();
    } else if (!wasActive && nowActive) {
      // Drop zombies rewritten by in-flight bridges after the disable clear.
      this.start({ purge: true });
    }
  }

  private liveEnabled(): boolean {
    return hooksLiveEnabled(this.config, this.store.current.cursorHooksInstalled);
  }

  private start(opts: { purge?: boolean } = {}): void {
    if (!this.liveEnabled() || this.sweepTimer) return;
    if (opts.purge) this.clearSidecarFiles();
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
        log.debug(`agent sidecar watch failed: ${String(error)}`);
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
  }

  private scan(): void {
    if (!this.liveEnabled()) {
      if (this.store.current.cursorAgentLive !== null) {
        this.store.patch({ cursorAgentLive: null });
        this.store.flush();
      }
      return;
    }
    this.openWatcher();

    const folder = this.workspacePath();
    const now = Date.now();
    const lives = [];
    for (const sidecar of readAgentSidecars(this.dir)) {
      if (!isAgentSidecarLive(sidecar, now)) continue;
      // Match ClaudeSessionProvider: missing cwd is not "every workspace".
      if (folder && !belongsTo(sidecar.cwd, folder)) continue;
      lives.push(sidecar);
    }

    const merged = mergeLiveSidecars(lives, now);
    this.store.patch({ cursorAgentLive: merged ? sidecarToLive(merged, now) : null });
    this.store.flush();
  }

  /** Drop leftover sidecars so a later scan cannot revive stale Agent presence. */
  private clearSidecarFiles(): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".json") && !name.endsWith(".json.lock")) continue;
      try {
        fs.unlinkSync(path.join(this.dir, name));
      } catch {
        // best-effort
      }
    }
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

/** Test helper: merge live sidecars in a dir without vscode. */
export function readLiveFromDir(dir: string, now: number = Date.now(), folder?: string) {
  const lives = [];
  for (const sidecar of readAgentSidecars(dir)) {
    if (!isAgentSidecarLive(sidecar, now)) continue;
    if (folder && !belongsTo(sidecar.cwd, folder)) continue;
    lives.push(sidecar);
  }
  const merged = mergeLiveSidecars(lives, now);
  return merged ? sidecarToLive(merged, now) : null;
}
