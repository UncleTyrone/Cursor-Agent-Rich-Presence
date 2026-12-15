/** Sidecar watch is only meaningful while detection is on and hooks are live. */
export function hooksLiveEnabled(
  config: {
    detectCursorAi: boolean;
    cursorAgentHooks: boolean;
  },
  /** When set, keep watching if hooks remain on disk after a failed uninstall. */
  hooksInstalled = false,
): boolean {
  if (!config.detectCursorAi) return false;
  return config.cursorAgentHooks || hooksInstalled;
}
