import type { Config } from "../config.js";
import { defaultActivityShow } from "../configDefaults.js";
import type { AgentOperation, CursorAgentLiveState } from "../agent/types.js";
import type { ClaudeLiveState, Snapshot } from "../state.js";

/**
 * Shared test fixtures. Excluded from the packaged extension by `.vscodeignore`
 * — this file exists so `format` and `build` assert against the same defaults,
 * since a golden payload is only meaningful if its inputs are the shipped ones.
 */

/** Mirrors the defaults in package.json, which is what users actually run. */
export const config: Config = {
  enabled: true,
  applicationId: "1",
  showElapsedTime: true,
  elapsedTimeResetsOnFileChange: false,
  idleTimeoutSeconds: 300,
  idleBehavior: "showIdle",
  detectClaudeCode: true,
  claudeCodeCommands: ["claude"],
  claudeCode: { liveActivity: true, showTokens: true },
  detectCursorAi: true,
  cursorAgentHooks: true,
  priority: ["claudeCode", "cursorAi", "editing", "idle"],
  privacy: {
    mode: "full",
    ignoredWorkspaces: [],
    ignoredFiles: ["**/.env", "**/*.pem"],
  },
  activity: defaultActivityShow(),
  templates: {
    editing: { details: "Editing {file}", state: "{workspace} — {branch}" },
    idle: { details: "Idle", state: "in {workspace}" },
    claudeCode: {
      details: "Claude Code — {claudeActivity}",
      state: "{claudeOpsSummary} — {sessionTitle} — {tokenSummary} — {workspace} — {branch}",
    },
    cursorAi: {
      details: "Cursor Agent — {agentActivity}",
      state: "{agentOpsSummary} — {workspace} — {branch}",
    },
  },
  buttons: [],
  statusBar: { enabled: true },
};

export const now = Date.now();

export function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    editor: null,
    workspace: { name: "my-project", folderPath: "/w" },
    git: { branch: "main", repoName: "my-project", remoteUrl: null },
    claudeCode: { sessions: 0, since: null },
    claudeLive: null,
    cursorAgentLive: null,
    cursorAi: { active: false, since: null, confidence: 0 },
    cursorHooksInstalled: false,
    focused: true,
    unfocusedSince: null,
    lastInputAt: now,
    sessionStartedAt: now,
    fileOpenedAt: now,
    ...overrides,
  };
}

export function live(overrides: Partial<ClaudeLiveState> = {}): ClaudeLiveState {
  const merged: ClaudeLiveState = {
    sessionId: "s1",
    startedAt: now,
    sessionTitle: "add rate limiting",
    model: "Opus",
    activity: { tool: "Edit", verb: "editing", target: "client.ts" },
    tokens: { input: 15500, output: 1200, usedPercentage: 8 },
    concurrent: [],
    partyCount: 1,
    ...overrides,
  };
  // Tests that only set activity still get a concurrent row so party/ops paths
  // match what mergeClaudeLive produces for a busy session.
  if (overrides.concurrent === undefined && merged.activity) {
    const a = merged.activity;
    if (a.tool != null || a.verb === "thinking" || a.verb === "responding") {
      const concurrent = [
        {
          sessionId: merged.sessionId,
          tool: a.tool,
          verb: a.verb,
          target: a.target,
          since: a.since ?? now,
        },
      ];
      return {
        ...merged,
        concurrent,
        partyCount:
          overrides.partyCount ?? Math.max(1, concurrent.length),
      };
    }
  }
  if (overrides.partyCount === undefined) {
    return {
      ...merged,
      partyCount: Math.max(merged.concurrent.length, merged.activity ? 1 : 0),
    };
  }
  return merged;
}

export function agentOp(overrides: Partial<AgentOperation> = {}): AgentOperation {
  return {
    id: "c1:main",
    parentId: null,
    kind: "main",
    tool: "Shell",
    verb: "running a command",
    target: "npm test",
    phase: "running",
    since: now,
    model: "gpt-test",
    category: "shell",
    ...overrides,
  };
}

export function agentLive(
  overrides: Partial<CursorAgentLiveState> = {},
): CursorAgentLiveState {
  const operations = overrides.operations ?? [agentOp()];
  const base: CursorAgentLiveState = {
    conversationId: "c1",
    startedAt: now,
    model: "gpt-test",
    source: "hooks",
    operations,
    updatedAt: now,
    partyCount: Math.max(1, operations.length),
  };
  const merged = { ...base, ...overrides };
  if (overrides.partyCount === undefined) {
    return { ...merged, partyCount: Math.max(1, merged.operations.length) };
  }
  return merged;
}

export function editor(overrides: Partial<NonNullable<Snapshot["editor"]>> = {}) {
  return {
    fileName: "build.ts",
    relPath: "src/presence/build.ts",
    languageId: "typescript",
    line: 12,
    column: 3,
    lineCount: 128,
    problems: 0,
    isUntitled: false,
    ...overrides,
  };
}
