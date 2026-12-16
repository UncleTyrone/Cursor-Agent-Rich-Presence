import * as vscode from "vscode";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Config } from "../config.js";
import type { Store } from "../state.js";
import { readHooksFile } from "../agent/hooksFile.js";
import { hasOurHooks, reconcileHooksJson, type HooksJson } from "../agent/hooksReconciler.js";
import { log } from "../log.js";

/**
 * Option A: auto-reconcile observe-only Cursor Agent hooks into
 * ~/.cursor/hooks.json. Copies the bridge script into a stable home path so
 * hooks survive extension updates.
 */

function cursorHome(): string {
  return path.join(os.homedir(), ".cursor");
}

function stateHome(): string {
  return path.join(cursorHome(), "cursor-ultimate-rich-presence");
}

export function hooksJsonPath(): string {
  return path.join(cursorHome(), "hooks.json");
}

export function installedBridgePath(): string {
  return path.join(stateHome(), "agent-bridge.mjs");
}

export class CursorHooksInstaller implements vscode.Disposable {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: Store,
    private config: Config,
  ) {
    this.apply();
  }

  updateConfig(config: Config): void {
    this.config = config;
    this.apply();
  }

  apply(): void {
    try {
      const enabled = this.config.cursorAgentHooks && this.config.detectCursorAi;
      // Uninstall must not depend on copying the bridge — a copy failure would
      // abort reconcile and leave our hooks installed while the session provider
      // already cleared live (setting-driven).
      if (enabled) this.ensureBridgeCopy();
      const hooksPath = hooksJsonPath();
      // Corrupt/unreadable hooks.json must throw — never treat as empty and wipe.
      const existing = readHooksFile(hooksPath);
      const next = reconcileHooksJson(existing, installedBridgePath(), enabled);
      writeHooks(hooksPath, next);
      this.store.patch({ cursorHooksInstalled: hasOurHooks(next) });
      log.info(
        hasOurHooks(next)
          ? "Cursor Agent hooks installed in ~/.cursor/hooks.json"
          : "Cursor Agent hooks not present in ~/.cursor/hooks.json",
      );
    } catch (error) {
      log.warn(`hooks install failed: ${String(error)}`);
      // Reflect disk, not the requested setting. A failed disable write leaves
      // our hooks installed — cursorHooksInstalled must stay true so the
      // session watcher keeps reading sidecars (and heuristic stays suppressed).
      // A failed enable must not claim installed if reconcile never landed.
      let installed = this.store.current.cursorHooksInstalled;
      try {
        installed = hasOurHooks(readHooksFile(hooksJsonPath()));
      } catch {
        // Unreadable: keep the previous store value.
      }
      this.store.patch({ cursorHooksInstalled: installed });
    }
  }

  private ensureBridgeCopy(): void {
    const src = path.join(this.context.extensionPath, "hooks", "cursor-agent", "bridge.mjs");
    const dest = installedBridgePath();
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(src)) {
      throw new Error(`bundled bridge missing at ${src}`);
    }
    const latest = fs.readFileSync(src, "utf8");
    let current = "";
    try {
      current = fs.readFileSync(dest, "utf8");
    } catch {
      // first install
    }
    if (current !== latest) {
      const temp = `${dest}.${process.pid}.tmp`;
      fs.writeFileSync(temp, latest, "utf8");
      fs.renameSync(temp, dest);
    }
  }

  dispose(): void {
    // Leave hooks in place on deactivate so presence keeps working across reloads.
    // Disabling `cursorAgentHooks` removes them via updateConfig/apply.
  }
}

function writeHooks(file: string, doc: HooksJson): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}
