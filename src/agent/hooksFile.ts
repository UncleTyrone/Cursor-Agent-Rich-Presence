/**
 * Load ~/.cursor/hooks.json without treating corrupt files as empty.
 * Missing file → null. Read/parse/shape errors throw so callers can abort
 * instead of overwriting foreign hooks.
 */

import * as fs from "node:fs";
import type { HooksJson } from "./hooksReconciler.js";

export function parseHooksJson(raw: string): HooksJson {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("hooks.json must be a JSON object");
  }
  return parsed as HooksJson;
}

/** Returns null only when the file does not exist. */
export function readHooksFile(file: string): HooksJson | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return parseHooksJson(raw);
}
