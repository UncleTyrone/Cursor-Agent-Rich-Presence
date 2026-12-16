import * as path from "node:path";

/**
 * Normalize a filesystem path for comparison.
 *
 * Cursor hooks on Windows often emit cwd as `/D:/Projects/foo` (drive letter
 * with a leading slash). `path.resolve` then yields `D:\D:\Projects\foo`, which
 * never matches the workspace `D:\Projects\foo` — Agent presence is filtered
 * out and Discord sticks on the last sticky editor file.
 */
export function normalizeFsPath(value: string): string {
  let p = value;
  if (process.platform === "win32") {
    // `/D:/...` or `\D:\...` → `D:/...`
    // `/D:/Projects/foo` → `D:/Projects/foo` (Cursor hook cwd shape on Windows).
    p = p.replace(/^[/\\]([A-Za-z]:)/, "$1");
  }
  let resolved = path.resolve(p);
  if (process.platform === "win32") {
    resolved = resolved.toLowerCase();
  }
  return resolved;
}

/**
 * Is `cwd` inside `folder`?
 *
 * Claude Code's working directory may be the workspace root or any
 * subdirectory of it. Compared on a path-segment boundary, so `/work/app`
 * does not match a sidecar from `/work/app2`.
 *
 * On Windows, compare case-insensitively: Cursor hook `cwd`/`workspace_roots`
 * often differ in drive/path casing from `vscode` `uri.fsPath`.
 */
export function belongsTo(cwd: string | null | undefined, folder: string): boolean {
  if (!cwd) return false;
  const a = normalizeFsPath(cwd);
  const b = normalizeFsPath(folder);
  if (a === b) return true;
  const prefix = b.endsWith(path.sep) ? b : b + path.sep;
  return a.startsWith(prefix);
}

/**
 * Longest root that contains `file` on a path-segment boundary.
 * Naive `startsWith` would map `…/app2/x` into root `…/app`.
 */
export function pickLongestContainingRoot(
  file: string,
  roots: readonly string[],
): string | undefined {
  let best: string | undefined;
  for (const root of roots) {
    if (!belongsTo(file, root)) continue;
    if (!best || normalizeFsPath(root).length > normalizeFsPath(best).length) best = root;
  }
  return best;
}
