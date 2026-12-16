/**
 * Idempotent merge of our Cursor hooks into a hooks.json document.
 * Preserves foreign entries; only adds/removes entries tagged with our marker.
 */

export const HOOK_MARKER = "cursor2discord-agent";

export type HooksJson = {
  version?: number;
  hooks?: Record<string, HookEntry[]>;
};

export interface HookEntry {
  command?: string;
  matcher?: string;
  timeout?: number;
  /** Our reconciler stamps this so uninstall can remove only our hooks. */
  _cursor2discord?: string;
  [key: string]: unknown;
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
    const kept = (entries ?? []).filter((e) => e._cursor2discord !== HOOK_MARKER);
    if (kept.length > 0) next.hooks![event] = kept;
  }

  if (!enabled) return next;

  const command = ourHookCommand(bridgePath);
  for (const event of OBSERVE_EVENTS) {
    const entry: HookEntry = {
      command,
      timeout: 5,
      _cursor2discord: HOOK_MARKER,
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
    (entries ?? []).some((e) => e._cursor2discord === HOOK_MARKER),
  );
}
