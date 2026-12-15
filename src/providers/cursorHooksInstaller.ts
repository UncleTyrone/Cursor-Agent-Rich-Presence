import * as vscode from "vscode";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Config } from "../config.js";
import type { Store } from "../state.js";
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
  return path.join(cursorHome(), "cursor2discord");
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
      this.ensureBridgeCopy();
      const hooksPath = hooksJsonPath();
      const existing = readHooks(hooksPath);
      const next = reconcileHooksJson(
        existing,
        installedBridgePath(),
        this.config.cursorAgentHooks && this.config.detectCursorAi,
      );
      writeHooks(hooksPath, next);
      this.store.patch({ cursorHooksInstalled: hasOurHooks(next) });
      log.info(
        hasOurHooks(next)
          ? "Cursor Agent hooks installed in ~/.cursor/hooks.json"
          : "Cursor Agent hooks not present in ~/.cursor/hooks.json",
      );
    } catch (error) {
      log.warn(`hooks install failed: ${String(error)}`);
      this.store.patch({ cursorHooksInstalled: false });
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

function readHooks(file: string): HooksJson | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as HooksJson;
  } catch {
    return null;
  }
}

function writeHooks(file: string, doc: HooksJson): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  fs.renameSync(temp, file);
}
