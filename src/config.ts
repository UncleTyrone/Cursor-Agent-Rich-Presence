import * as vscode from "vscode";
import { DEFAULT_APPLICATION_ID } from "./constants.js";
import { defaultActivityShow, type ActivityShowConfig } from "./configDefaults.js";

export type { ActivityShowConfig } from "./configDefaults.js";
export { defaultActivityShow } from "./configDefaults.js";

export type ActivityKind = "claudeCode" | "cursorAi" | "editing" | "idle";
export type PrivacyMode = "full" | "hideFileNames" | "hideWorkspace" | "minimal";
export type IdleBehavior = "showIdle" | "clearPresence" | "ignore";

export interface ButtonConfig {
  readonly label: string;
  readonly url: string;
}

export interface TemplatePair {
  readonly details: string;
  readonly state: string;
}

export interface Config {
  readonly enabled: boolean;
  readonly applicationId: string;
  readonly showElapsedTime: boolean;
  readonly elapsedTimeResetsOnFileChange: boolean;
  readonly idleTimeoutSeconds: number;
  readonly idleBehavior: IdleBehavior;
  readonly detectClaudeCode: boolean;
  readonly claudeCodeCommands: readonly string[];
  readonly claudeCode: {
    readonly liveActivity: boolean;
    readonly showTokens: boolean;
  };
  readonly detectCursorAi: boolean;
  /** Auto-install observe-only hooks into ~/.cursor/hooks.json. */
  readonly cursorAgentHooks: boolean;
  readonly priority: readonly ActivityKind[];
  readonly privacy: {
    readonly mode: PrivacyMode;
    readonly ignoredWorkspaces: readonly string[];
    readonly ignoredFiles: readonly string[];
  };
  readonly activity: ActivityShowConfig;
  readonly templates: Readonly<Record<ActivityKind, TemplatePair>>;
  readonly buttons: readonly ButtonConfig[];
  readonly statusBar: { readonly enabled: boolean };
}

const SECTION = "cursorUltimateRichPresence";

export function readConfig(): Config {
  const c = vscode.workspace.getConfiguration(SECTION);

  // A blank applicationId means "use the app this project ships".
  const applicationId = c.get<string>("applicationId", "").trim() || DEFAULT_APPLICATION_ID;

  return {
    enabled: c.get<boolean>("enabled", true),
    applicationId,
    showElapsedTime: c.get<boolean>("showElapsedTime", true),
    // Default true: Discord's timer should track the current file/activity, not
    // how long Cursor has been open (that read as "19:58" on a fresh open).
    elapsedTimeResetsOnFileChange: c.get<boolean>("elapsedTimeResetsOnFileChange", false),
    idleTimeoutSeconds: Math.max(0, c.get<number>("idleTimeoutSeconds", 300)),
    idleBehavior: c.get<IdleBehavior>("idleBehavior", "showIdle"),
    detectClaudeCode: c.get<boolean>("detectClaudeCode", true),
    claudeCodeCommands: c.get<string[]>("claudeCodeCommands", ["claude", "claude-code"]),
    claudeCode: {
      liveActivity: c.get<boolean>("claudeCode.liveActivity", true),
      showTokens: c.get<boolean>("claudeCode.showTokens", true),
    },
    detectCursorAi: c.get<boolean>("detectCursorAi", true),
    cursorAgentHooks: c.get<boolean>("cursorAgentHooks", true),
    priority: c.get<ActivityKind[]>("priority", ["claudeCode", "cursorAi", "editing", "idle"]),
    privacy: {
      mode: c.get<PrivacyMode>("privacy.mode", "full"),
      ignoredWorkspaces: c.get<string[]>("privacy.ignoredWorkspaces", []),
      ignoredFiles: c.get<string[]>("privacy.ignoredFiles", [
        "**/.env",
        "**/.env.*",
        "**/*.pem",
        "**/*.key",
      ]),
    },
    activity: {
      shell: c.get<boolean>("activity.shell", true),
      read: c.get<boolean>("activity.read", true),
      write: c.get<boolean>("activity.write", true),
      search: c.get<boolean>("activity.search", true),
      mcp: c.get<boolean>("activity.mcp", true),
      task: c.get<boolean>("activity.task", true),
      tab: c.get<boolean>("activity.tab", true),
      thinking: c.get<boolean>("activity.thinking", true),
      other: c.get<boolean>("activity.other", true),
      model: c.get<boolean>("activity.model", true),
      tokens: c.get<boolean>("activity.tokens", true),
      workspace: c.get<boolean>("activity.workspace", true),
      file: c.get<boolean>("activity.file", true),
      git: c.get<boolean>("activity.git", true),
    },
    templates: {
      editing: {
        details: c.get<string>("templates.editing.details", "Editing {file}"),
        state: c.get<string>("templates.editing.state", "{workspace} — {branch}"),
      },
      idle: {
        details: c.get<string>("templates.idle.details", "Idle"),
        state: c.get<string>("templates.idle.state", "in {workspace}"),
      },
      claudeCode: {
        details: c.get<string>("templates.claudeCode.details", "Claude Code — {claudeActivity}"),
        state: c.get<string>(
          "templates.claudeCode.state",
          "{claudeOpsSummary} — {sessionTitle} — {tokenSummary} — {workspace} — {branch}",
        ),
      },
      cursorAi: {
        details: c.get<string>(
          "templates.cursorAi.details",
          "Cursor Agent — {agentActivity}",
        ),
        state: c.get<string>(
          "templates.cursorAi.state",
          "{agentOpsSummary} — {workspace} — {branch}",
        ),
      },
    },
    buttons: (c.get<ButtonConfig[]>("buttons", []) ?? []).slice(0, 2),
    statusBar: { enabled: c.get<boolean>("statusBar.enabled", true) },
  };
}

/** Fires on any change under the `cursorUltimateRichPresence.` section. */
export function onConfigChange(listener: (config: Config) => void): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration(SECTION)) listener(readConfig());
  });
}
