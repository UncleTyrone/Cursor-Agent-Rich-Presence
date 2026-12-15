import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Config } from "../config.js";
import type { Store } from "../state.js";
import { hooksLiveEnabled } from "../agent/hooksLive.js";
import {
  agentSessionsDir,
  isAgentSidecarLive,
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
 * Sidecars are only authoritative while hooks are installed (`cursorAgentHooks`).
 * Disabling hooks must clear live state and leftover session files so Discord
 * does not keep showing stale Agent ops (and so the edit heuristic can resume).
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
    const wasActive = hooksLiveEnabled(this.config);
    this.config = config;
    const nowActive = hooksLiveEnabled(config);
    if (wasActive && !nowActive) {
      this.stop();
      this.clearSidecarFiles();
      this.store.patch({ cursorAgentLive: null });
      this.store.flush();
    } else if (!wasActive && nowActive) {
      this.start();
    }
  }

  private start(): void {
    if (!hooksLiveEnabled(this.config) || this.watcher) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      this.watcher = fs.watch(this.dir, () => this.refresh());
      this.watcher.on("error", (error) => {
        log.debug(`agent sidecar watch failed: ${String(error)}`);
        this.stop();
      });
    } catch (error) {
      log.debug(`could not watch ${this.dir}: ${String(error)}`);
      return;
    }
    this.sweepTimer = setInterval(() => this.scan(), SWEEP_MS);
    this.scan();
  }

  private stop(): void {
    this.refresh.cancel();
    this.watcher?.close();
    this.watcher = undefined;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  private scan(): void {
    if (!hooksLiveEnabled(this.config)) {
      if (this.store.current.cursorAgentLive !== null) {
        this.store.patch({ cursorAgentLive: null });
        this.store.flush();
      }
      return;
    }

    const folder = this.workspacePath();
    const now = Date.now();
    let best = undefined as ReturnType<typeof readAgentSidecars>[number] | undefined;

    for (const sidecar of readAgentSidecars(this.dir)) {
      if (!isAgentSidecarLive(sidecar, now)) continue;
      // Match ClaudeSessionProvider: missing cwd is not "every workspace".
      if (folder && !belongsTo(sidecar.cwd, folder)) continue;
      if (!best || sidecar.updatedAt > best.updatedAt) best = sidecar;
    }

    this.store.patch({ cursorAgentLive: best ? sidecarToLive(best) : null });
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
      if (!name.endsWith(".json")) continue;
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

/** Test helper: parse a single sidecar file without vscode. */
export function readLiveFromDir(dir: string, now: number = Date.now(), folder?: string) {
  let best = undefined as ReturnType<typeof readAgentSidecars>[number] | undefined;
  for (const sidecar of readAgentSidecars(dir)) {
    if (!isAgentSidecarLive(sidecar, now)) continue;
    if (folder && !belongsTo(sidecar.cwd, folder)) continue;
    if (!best || sidecar.updatedAt > best.updatedAt) best = sidecar;
  }
  return best ? sidecarToLive(best) : null;
}
