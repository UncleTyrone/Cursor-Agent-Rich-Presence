import * as path from "node:path";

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
  let a = path.resolve(cwd);
  let b = path.resolve(folder);
  if (process.platform === "win32") {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  if (a === b) return true;
  const prefix = b.endsWith(path.sep) ? b : b + path.sep;
  return a.startsWith(prefix);
}
