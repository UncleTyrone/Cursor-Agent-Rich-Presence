/**
 * Idempotent merge of our Cursor hooks into a hooks.json document.
 * Preserves foreign entries; only adds/removes entries tagged with our marker.
 */

export const HOOK_MARKER = "cursor-agent-rich-presence-agent";

export type HooksJson = {
  version?: number;
  hooks?: Record<string, HookEntry[]>;
};

export interface HookEntry {
  command?: string;
  matcher?: string;
  timeout?: number;
  /** Our reconciler stamps this so uninstall can remove only our hooks. */
  _cursorAgentRichPresence?: string;
  /** Legacy marker from Cursor Discord Rich Presence builds — stripped on reconcile. */
  _cursorDiscordRichPresence?: string;
  /** Legacy marker from Cursor Ultimate Rich Presence — stripped on reconcile. */
  _cursorUltimateRichPresence?: string;
  /** Legacy marker from the cursor2discord package id — stripped on reconcile. */
  _cursor2discord?: string;
  [key: string]: unknown;
}

const LEGACY_DISCORD_HOOK_MARKER = "cursor-discord-rich-presence-agent";
const LEGACY_ULTIMATE_HOOK_MARKER = "cursor-ultimate-rich-presence-agent";
const LEGACY_CURSOR2DISCORD_HOOK_MARKER = "cursor2discord-agent";

function isOurHookEntry(e: HookEntry): boolean {
  return (
    e._cursorAgentRichPresence === HOOK_MARKER ||
    e._cursorDiscordRichPresence === LEGACY_DISCORD_HOOK_MARKER ||
    e._cursorDiscordRichPresence === HOOK_MARKER ||
    e._cursorUltimateRichPresence === LEGACY_ULTIMATE_HOOK_MARKER ||
    e._cursorUltimateRichPresence === HOOK_MARKER ||
    e._cursor2discord === LEGACY_CURSOR2DISCORD_HOOK_MARKER ||
    e._cursor2discord === LEGACY_DISCORD_HOOK_MARKER ||
    e._cursor2discord === LEGACY_ULTIMATE_HOOK_MARKER ||
    e._cursor2discord === HOOK_MARKER
  );
}

const OBSERVE_EVENTS = [
  "sessionStart",
  "sessionEnd",
  "preToolUse",
  "postToolUse",
  "postToolUseFailure",
  "beforeShellExecution",
  "afterShellExecution",
  "beforeMCPExecution",
  "afterMCPExecution",
  "beforeReadFile",
  "afterFileEdit",
  "beforeTabFileRead",
  "afterTabFileEdit",
  "subagentStart",
  "subagentStop",
  "stop",
  "afterAgentThought",
  "afterAgentResponse",
] as const;

export function ourHookCommand(bridgePath: string): string {
  // Quoted for Windows paths with spaces.
  return `node "${bridgePath}"`;
}

export function reconcileHooksJson(
  existing: HooksJson | null | undefined,
  bridgePath: string,
  enabled: boolean,
): HooksJson {
  const next: HooksJson = {
    version: existing?.version ?? 1,
    hooks: {},
  };

  const incoming = existing?.hooks ?? {};
  for (const [event, entries] of Object.entries(incoming)) {
    const kept = (entries ?? []).filter((e) => !isOurHookEntry(e));
    if (kept.length > 0) next.hooks![event] = kept;
  }

  if (!enabled) return next;

  const command = ourHookCommand(bridgePath);
  for (const event of OBSERVE_EVENTS) {
    const entry: HookEntry = {
      command,
      timeout: 5,
      _cursorAgentRichPresence: HOOK_MARKER,
    };
    const list = next.hooks![event] ?? [];
    list.push(entry);
    next.hooks![event] = list;
  }

  return next;
}

export function hasOurHooks(doc: HooksJson | null | undefined): boolean {
  if (!doc?.hooks) return false;
  return Object.values(doc.hooks).some((entries) =>
    (entries ?? []).some((e) => isOurHookEntry(e)),
  );
}
