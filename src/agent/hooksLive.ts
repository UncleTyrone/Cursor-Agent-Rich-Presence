/** Sidecar watch is only meaningful while detection and hooks are both on. */
export function hooksLiveEnabled(config: {
  detectCursorAi: boolean;
  cursorAgentHooks: boolean;
}): boolean {
  return config.detectCursorAi && config.cursorAgentHooks;
}
