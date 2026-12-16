import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Config } from "../config.js";
import type { CursorAgentLiveState, Store } from "../state.js";
import { isTaskPlaceholder } from "../agent/types.js";
import { hooksLiveEnabled } from "../agent/hooksLive.js";
import {
  agentSessionsDir,
  filterAgentSidecarsForWorkspace,
  isAgentSidecarLive,
  mergeLiveSidecars,
  parseAgentSidecar,
  readAgentSidecars,
  sidecarToLive,
  type AgentSidecar,
} from "../agent/sidecar.js";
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
/** Keep the last real tool on the card long enough for Discord's coalesce. */
const BUSY_STICKY_MS = 8_000;

function hasDisplayableOps(live: CursorAgentLiveState): boolean {
  return live.operations.some(
    (op) => op.category !== "tab" && !isTaskPlaceholder(op),
  );
}

export class CursorAgentSessionProvider implements vscode.Disposable {
  private readonly dir: string;
  private readonly disposables: vscode.Disposable[] = [];
  private watcher: fs.FSWatcher | undefined;
  private sweepTimer: NodeJS.Timeout | undefined;
  private readonly refresh = debounce<void>(() => this.scan(), DEBOUNCE_MS);
  private sticky: { live: CursorAgentLiveState; until: number } | null = null;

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
      this.sticky = null;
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

    try {
      const folder = this.workspacePath();
      const now = Date.now();
      const live: AgentSidecar[] = [];
      for (const sidecar of readAgentSidecars(this.dir)) {
        if (!isAgentSidecarLive(sidecar, now)) continue;
        live.push(sidecar);
      }
      // Keep parent-linked workers even when their cwd is null/outside the folder.
      const lives = filterAgentSidecarsForWorkspace(live, folder);
      const merged = mergeLiveSidecars(lives, now);
      const next = merged ? sidecarToLive(merged, now) : null;
      this.store.patch({ cursorAgentLive: this.withSticky(next, now) });
      this.store.flush();
    } catch (error) {
      // Corrupt sidecar ops must not freeze the sweep / suppress heuristic forever.
      log.debug(`agent sidecar scan failed: ${String(error)}`);
    }
  }

  /**
   * After `stop` clears ops, Discord still needs a few seconds of the last
   * Write/Read or the coalesce window only ever sees Editing.
   */
  private withSticky(
    next: CursorAgentLiveState | null,
    now: number,
  ): CursorAgentLiveState | null {
    if (next && hasDisplayableOps(next)) {
      this.sticky = { live: next, until: now + BUSY_STICKY_MS };
      return next;
    }
    if (this.sticky && now < this.sticky.until) return this.sticky.live;
    this.sticky = null;
    return next;
  }

  /**
   * Drop leftover sidecars for *this* workspace only. The sessions dir is shared
   * across Cursor windows — never wipe another window's live Agent files.
   */
  private clearSidecarFiles(): void {
    const folder = this.workspacePath();
    // Without a folder we cannot scope safely — leave the shared dir alone.
    if (!folder) return;

    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    const entries: { full: string; sidecar: AgentSidecar }[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const full = path.join(this.dir, name);
      try {
        const sidecar = parseAgentSidecar(JSON.parse(fs.readFileSync(full, "utf8")));
        if (sidecar) entries.push({ full, sidecar });
      } catch {
        // Leave unreadable/version-skewed files alone — another window may own them.
      }
    }
    // Filter the full set so linked null-cwd workers see their parent and are cleared too.
    const clearIds = new Set(
      filterAgentSidecarsForWorkspace(
        entries.map((e) => e.sidecar),
        folder,
      ).map((s) => s.conversationId),
    );
    for (const { full, sidecar } of entries) {
      if (!clearIds.has(sidecar.conversationId)) continue;
      try {
        fs.unlinkSync(full);
      } catch {
        // best-effort
      }
      try {
        fs.unlinkSync(`${full}.lock`);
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
    this.sticky = null;
    for (const disposable of this.disposables) disposable.dispose();
  }
}

/** Test helper: merge live sidecars in a dir without vscode. */
export function readLiveFromDir(dir: string, now: number = Date.now(), folder?: string) {
  const live = [];
  for (const sidecar of readAgentSidecars(dir)) {
    if (!isAgentSidecarLive(sidecar, now)) continue;
    live.push(sidecar);
  }
  const lives = filterAgentSidecarsForWorkspace(live, folder);
  const merged = mergeLiveSidecars(lives, now);
  return merged ? sidecarToLive(merged, now) : null;
}
