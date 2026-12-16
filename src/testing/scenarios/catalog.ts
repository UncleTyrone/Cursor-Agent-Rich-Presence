import { agentLive, agentOp, config, editor, live, now, snapshot } from "../fixtures.js";
import type { Scenario } from "./types.js";

export const scenarios: Scenario[] = [
  {
    name: "editing",
    description: "Plain editing presence",
    steps: [
      {
        at: 0,
        patch: { editor: editor(), lastInputAt: now },
        expect: "non-null",
        expectDetails: "Editing build.ts",
      },
    ],
  },
  {
    name: "idle",
    description: "Idle after no input",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          lastInputAt: now - 400_000,
        },
        expect: "non-null",
        expectDetails: "Idle",
      },
    ],
  },
  {
    name: "claude-live-tool",
    description: "Claude Code live sidecar wins",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          claudeLive: live(),
          sessionStartedAt: now - 3 * 3_600_000 - 12 * 60_000,
        },
        expect: "non-null",
        expectDetails: "Claude Code — editing client.ts",
      },
    ],
  },
  {
    name: "claude-beats-cursor-agent",
    description: "Priority: Claude Code over Cursor Agent",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          claudeLive: live(),
          cursorAgentLive: agentLive(),
          cursorHooksInstalled: true,
        },
        expect: "non-null",
        expectDetails: "Claude Code — editing client.ts",
      },
    ],
  },
  {
    name: "cursor-agent-shell",
    description: "Cursor Agent shell from hooks",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          cursorHooksInstalled: true,
          cursorAgentLive: agentLive(),
        },
        expect: "non-null",
        expectDetails: "Cursor Agent — running a command npm test",
      },
    ],
  },
  {
    name: "cursor-agent-parallel",
    description: "Parallel subagents encode party size",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          cursorHooksInstalled: true,
          cursorAgentLive: agentLive({
            operations: [
              agentOp({
                id: "c1:sub:a",
                kind: "subagent",
                parentId: "c1:main",
                target: "explore.ts",
                category: "read",
                tool: "Read",
                verb: "reading",
                since: now,
              }),
              agentOp({
                id: "c1:sub:b",
                kind: "subagent",
                parentId: "c1:main",
                target: "npm test",
                category: "shell",
                tool: "Shell",
                verb: "running a command",
                since: now + 1,
              }),
            ],
          }),
        },
        expect: "non-null",
        expectPartySize: [2, 2],
        expectStateIncludes: "2 agents",
      },
    ],
  },
  {
    name: "claude-parallel",
    description: "Parallel Claude agents encode party size (not freshest-only)",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          claudeLive: live({
            concurrent: [
              {
                sessionId: "writer",
                tool: "Write",
                verb: "writing",
                target: "a.ts",
                since: now - 2_000,
              },
              {
                sessionId: "searcher",
                tool: "Grep",
                verb: "searching",
                target: null,
                since: now - 500,
              },
              {
                sessionId: "shell",
                tool: "Bash",
                verb: "running a command",
                target: "sleep",
                since: now,
              },
            ],
          }),
        },
        expect: "non-null",
        expectPartySize: [3, 3],
        expectStateIncludes: "3 agents",
      },
    ],
  },
  {
    name: "heuristic-suppressed-when-hooks-installed",
    description: "No false agent when hooks installed but idle",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          cursorHooksInstalled: true,
          cursorAi: { active: true, since: now, confidence: 1 },
          cursorAgentLive: null,
          lastInputAt: now,
        },
        expect: "non-null",
        expectDetails: "Editing build.ts",
      },
    ],
  },
  {
    name: "heuristic-fallback-without-hooks",
    description: "Heuristic may show agent only when hooks absent",
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          cursorHooksInstalled: false,
          cursorAi: { active: true, since: now, confidence: 0.95 },
          lastInputAt: now,
        },
        expect: "non-null",
        expectDetails: "Cursor Agent — working",
      },
    ],
  },
  {
    name: "activity-toggle-hides-shell",
    description: "Granular toggle drops shell ops",
    config: { activity: { ...config.activity, shell: false } },
    steps: [
      {
        at: 0,
        patch: {
          editor: editor(),
          cursorHooksInstalled: true,
          cursorAgentLive: agentLive({
            operations: [agentOp({ category: "shell" })],
          }),
        },
        // No visible ops → do not monopolize presence; fall through to editing.
        expect: "non-null",
        expectDetails: "Editing build.ts",
      },
    ],
  },
  {
    name: "privacy-minimal",
    description: "minimal privacy hides file/workspace",
    config: { privacy: { ...config.privacy, mode: "minimal" } },
    steps: [
      {
        at: 0,
        patch: { editor: editor(), lastInputAt: now },
        expect: "non-null",
        expectDetails: "Editing",
      },
    ],
  },
];

// silence unused in case of tree-shaking confusion
void snapshot;
