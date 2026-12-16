import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { belongsTo } from "./paths.js";

export interface IdeLock {
  readonly pid: number;
  readonly workspaceFolders: readonly string[];
}

/** How long an IDE / null-pid sidecar may stay live after the last hook write. */
export const IDE_STALE_MS = 30 * 60 * 1000;

export function ideLockDir(): string {
  return path.join(os.homedir(), ".claude", "ide");
}

/** `kill(pid, 0)` throws ESRCH for a dead process without signalling it. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Read `~/.claude/ide/*.lock` files written by the Claude Code IDE extension. */
export function readIdeLocks(dir: string = ideLockDir()): IdeLock[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }

  const out: IdeLock[] = [];
  for (const name of names) {
    if (!name.endsWith(".lock")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as {
        pid?: unknown;
        workspaceFolders?: unknown;
      };
      if (typeof parsed?.pid !== "number") continue;
      const folders = Array.isArray(parsed.workspaceFolders)
        ? parsed.workspaceFolders.filter((f): f is string => typeof f === "string" && f.length > 0)
        : [];
      out.push({ pid: parsed.pid, workspaceFolders: folders });
    } catch {
      // Corrupt or half-written; skip.
    }
  }
  return out;
}

/** Alive locks whose workspaceFolders contain `folder`. */
export function liveIdeLocksFor(
  folder: string | undefined,
  locks: readonly IdeLock[] = readIdeLocks(),
): IdeLock[] {
  return locks.filter((lock) => {
    if (!isProcessAlive(lock.pid)) return false;
    if (!folder) return false;
    return lock.workspaceFolders.some((root) => belongsTo(folder, root) || belongsTo(root, folder));
  });
}

/**
 * Does this sidecar belong to the workspace folder?
 *
 * Null cwd never matches — guessing via IDE locks is wrong with multiple
 * windows. The bridge fills cwd from a lock only when unambiguous.
 */
export function sidecarBelongsToWorkspace(
  cwd: string | null | undefined,
  folder: string | readonly string[] | undefined,
  _locks: readonly IdeLock[],
): boolean {
  // No folder → adopt nothing (same as Cursor agent filter). Empty/untitled
  // windows must not pin another project's Claude session.
  // Multi-root: match any workspace folder (not only the active editor's root).
  if (!folder) return false;
  const folders = typeof folder === "string" ? [folder] : folder;
  if (folders.length === 0) return false;
  return folders.some((f) => belongsTo(cwd, f));
}

/**
 * Is the session behind this sidecar still running?
 *
 * - `runtime: "cli"` → alive while the stamped pid lives, OR while hooks /
 *   statusline are still writing (freshness). Hook `process.ppid` on Windows is
 *   often a short-lived wrapper; statusline deliberately omits pid, so a dead
 *   ppid used to drop a live CLI session and Discord fell back to Editing.
 * - `runtime: "ide"` or null pid → freshness (`ideStaleMs`).
 * - Missing `runtime` (older plugin): treat as CLI if the pid is alive and is
 *   **not** an IDE lock pid; if it matches an IDE lock, use freshness so the
 *   editor process cannot immortalize a finished panel chat.
 */
export function isClaudeSidecarLive(
  sidecar: {
    pid: number | null;
    updatedAt: number;
    cwd?: string | null;
    runtime?: string | null;
  },
  now: number,
  _cliStaleMs: number,
  locks: readonly IdeLock[],
  _folder?: string,
  ideStaleMs: number = IDE_STALE_MS,
): boolean {
  if (sidecar.runtime === "ide" || typeof sidecar.pid !== "number") {
    return now - sidecar.updatedAt <= ideStaleMs;
  }

  const lockPid = locks.some((lock) => lock.pid === sidecar.pid);
  if (sidecar.runtime === "cli" || !lockPid) {
    if (isProcessAlive(sidecar.pid)) return true;
    // Dead hook parent, but the session is still writing — keep it.
    return now - sidecar.updatedAt <= ideStaleMs;
  }

  // Legacy sidecar stamped the IDE lock pid while the lock is still present.
  return now - sidecar.updatedAt <= ideStaleMs;
}
