import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { TOOL_HOLD_MS } from "../presence/toolHold.js";
import {
  claudeSidecarPartySlots,
  mergeClaudeLive,
  type ClaudeSidecarLike,
} from "./claudeMerge.js";

const now = 1_000_000;
const folder = "D:/Projects/Cursor2Discord";
const staleMs = 6 * 60 * 60 * 1000;

function side(overrides: Partial<ClaudeSidecarLike> = {}): ClaudeSidecarLike {
  return {
    version: 1,
    sessionId: "s1",
    pid: null,
    cwd: folder,
    runtime: "ide",
    sessionTitle: null,
    model: "Opus",
    startedAt: now - 10_000,
    updatedAt: now,
    activity: {
      tool: "Bash",
      verb: "running a command",
      target: "sleep",
      since: now,
    },
    tokens: null,
    ...overrides,
  };
}

describe("mergeClaudeLive", () => {
  it("THE BUG: must keep all parallel Claude agents, not only the freshest", () => {
    // Matches the Discord failure: UI had 3 agents, card showed only
    // "Claude Code — running a command sleep" because scan kept max(updatedAt).
    // Null-cwd Task orphans need the same CLI pid as a busy rooted sibling.
    // Shared pid = same Claude process (IDE sidecars stay live via freshness).
    const cliPid = 42_424;
    const writer = side({
      sessionId: "agent-writer",
      pid: cliPid,
      updatedAt: now - 2_000,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "agent1-a.ts",
        since: now - 2_000,
      },
    });
    const searcher = side({
      sessionId: "agent-searcher",
      pid: cliPid,
      cwd: null, // Task agents often omit cwd
      updatedAt: now - 500,
      activity: {
        tool: "Grep",
        verb: "searching",
        target: null,
        since: now - 500,
      },
    });
    const shell = side({
      sessionId: "agent-shell",
      pid: cliPid,
      updatedAt: now,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "sleep",
        since: now,
      },
    });

    const live = mergeClaudeLive([writer, searcher, shell], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 3);
    assert.equal(live.concurrent.length, 3);
    assert.ok(live.concurrent.some((a) => a.verb === "writing"));
    assert.ok(live.concurrent.some((a) => a.verb === "searching"));
    assert.ok(live.concurrent.some((a) => a.tool === "Bash"));
  });

  it("THE BUG: IDE pid-null parent must still adopt null-cwd Task agents", () => {
    // Live Discord: "1 agent — up 0m" + rotating sleep while Claude UI had 3.
    // Panel hooks stamp pid:null / runtime:ide — shared-pid adoption never fired.
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      updatedAt: now - 1_000,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "sleep",
        since: now - 1_000,
      },
    });
    const writer = side({
      sessionId: "task-writer",
      pid: null,
      runtime: "ide",
      cwd: null,
      updatedAt: now - 800,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "agent1-a.ts",
        since: now - 800,
      },
    });
    const searcher = side({
      sessionId: "task-searcher",
      pid: null,
      runtime: "ide",
      cwd: null,
      updatedAt: now - 400,
      activity: {
        tool: "Grep",
        verb: "searching",
        target: null,
        since: now - 400,
      },
    });
    const shell = side({
      sessionId: "task-shell",
      pid: null,
      runtime: "ide",
      cwd: null,
      updatedAt: now,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "ls",
        since: now,
      },
    });

    const live = mergeClaudeLive([parent, writer, searcher, shell], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 4);
    assert.equal(live.concurrent.length, 4, live.concurrent.map((a) => a.sessionId).join(","));
  });

  it("does not adopt null-cwd orphans when no rooted session exists", () => {
    const orphan = side({
      sessionId: "orphan",
      cwd: null,
      activity: { tool: "Bash", verb: "running a command", target: "sleep", since: now },
    });
    assert.equal(mergeClaudeLive([orphan], folder, [], now, staleMs), null);
  });

  it("THE BUG: idle parent after Stop must still keep busy Task orphans in party", () => {
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      startedAt: now - 10_000,
      updatedAt: now - 1_000,
      activity: null,
      operations: {},
    });
    const writer = side({
      sessionId: "task-writer",
      pid: null,
      runtime: "ide",
      cwd: null,
      startedAt: now - 9_000,
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now,
      },
    });
    const searcher = side({
      sessionId: "task-searcher",
      pid: null,
      runtime: "ide",
      cwd: null,
      startedAt: now - 8_500,
      updatedAt: now - 50,
      activity: {
        tool: "Grep",
        verb: "searching",
        target: null,
        since: now - 50,
      },
    });
    const shell = side({
      sessionId: "task-shell",
      pid: null,
      runtime: "ide",
      cwd: null,
      startedAt: now - 8_000,
      updatedAt: now - 20,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "ls",
        since: now - 20,
      },
    });
    const live = mergeClaudeLive([parent, writer, searcher, shell], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 3, live.concurrent.map((a) => a.sessionId).join(","));
  });

  it("keeps a single busy session as concurrent length 1", () => {
    const one = side();
    const live = mergeClaudeLive([one], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.concurrent.length, 1);
    assert.equal(live.activity?.verb, "running a command");
  });

  it("does not adopt foreign null-cwd agents via an idle rooted IDE_STALE session", () => {
    const idleRooted = side({
      sessionId: "idle-here",
      cwd: folder,
      updatedAt: now - 60_000,
      activity: null,
      sessionTitle: "local work",
      tokens: { input: 100, output: 10, usedPercentage: 1 },
    });
    const foreignOrphan = side({
      sessionId: "other-project-task",
      cwd: null,
      updatedAt: now,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "sleep",
        since: now,
      },
    });
    const live = mergeClaudeLive([idleRooted, foreignOrphan], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.concurrent.length, 0);
    assert.equal(live.sessionTitle, "local work");
  });

  it("keeps title/tokens/startedAt from rooted parent, not freshest Task orphan", () => {
    const cliPid = 99_001;
    const parent = side({
      sessionId: "parent",
      pid: cliPid,
      cwd: folder,
      startedAt: now - 120_000,
      updatedAt: now - 1_000,
      sessionTitle: "add rate limiting",
      model: "Opus",
      tokens: { input: 15500, output: 1200, usedPercentage: 8 },
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now - 1_000,
      },
    });
    const orphan = side({
      sessionId: "task-orphan",
      pid: cliPid,
      cwd: null,
      startedAt: now - 2_000,
      updatedAt: now,
      sessionTitle: null,
      model: null,
      tokens: null,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "sleep",
        since: now,
      },
    });
    const live = mergeClaudeLive([parent, orphan], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.concurrent.length, 2);
    assert.equal(live.sessionTitle, "add rate limiting");
    assert.equal(live.tokens?.input, 15500);
    assert.equal(live.startedAt, now - 120_000);
    assert.equal(live.model, "Opus");
  });

  it("busy rooted must not adopt a foreign null-cwd orphan without shared pid", () => {
    const rooted = side({
      sessionId: "project-a",
      pid: 111,
      cwd: folder,
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now,
      },
    });
    const foreign = side({
      sessionId: "project-b-task",
      pid: 222,
      cwd: null,
      updatedAt: now,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "sleep",
        since: now,
      },
    });
    const live = mergeClaudeLive([rooted, foreign], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.concurrent.length, 1);
    assert.equal(live.concurrent[0]?.sessionId, "project-a");
  });

  it("THE BUG: one session file with 3 Task operations must report 3 agents", () => {
    // Live disk during Phase C: only the parent IDE sidecar updated. Three Task
    // agents shared session_id and overwrote a single activity → Discord "1 agent".
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      updatedAt: now,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "sleep",
        since: now,
      },
      operations: {
        toolu_writer: {
          id: "toolu_writer",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 3_000,
        },
        toolu_searcher: {
          id: "toolu_searcher",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 2_000,
        },
        toolu_shell: {
          id: "toolu_shell",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 1_000,
        },
        toolu_sleep: {
          id: "toolu_sleep",
          kind: "tool",
          tool: "Bash",
          verb: "running a command",
          target: "sleep",
          since: now,
        },
      },
    });
    const live = mergeClaudeLive([parent], folder, [], now, staleMs);
    assert.ok(live);
    // 3 Task slots own party size while parent is still busy.
    assert.equal(live.partyCount, 3);
    assert.equal(live.concurrent.length, 3);
  });

  it("THE BUG: leftover Task delegating after agents gone must not stick Claude", () => {
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      updatedAt: now,
      activity: null,
      operations: {
        toolu_writer: {
          id: "toolu_writer",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 3_000,
        },
        toolu_searcher: {
          id: "toolu_searcher",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 2_000,
        },
        toolu_shell: {
          id: "toolu_shell",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 1_000,
        },
      },
    });
    const live = mergeClaudeLive([parent], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 0);
    assert.equal(live.concurrent.length, 0);
  });

  it("THE BUG: mid-spawn must keep 3 agents while only 1 subagent has hooked", () => {
    // First agent_id appeared; two Task placeholders still pending. Old merge
    // preferred agents-only → Discord 3→1 while Claude UI still showed 3.
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "agent1-a.ts",
        since: now,
      },
      operations: {
        toolu_writer: {
          id: "toolu_writer",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 3_000,
        },
        toolu_searcher: {
          id: "toolu_searcher",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 2_000,
        },
        toolu_shell: {
          id: "toolu_shell",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 1_000,
        },
        agent_writer: {
          id: "agent_writer",
          kind: "agent",
          tool: "Write",
          verb: "writing",
          target: "agent1-a.ts",
          since: now,
        },
      },
    });
    const live = mergeClaudeLive([parent], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 3, "Task slots keep party at 3");
    // Focus may only list the hooked agent — partyCount is the Discord number.
    assert.equal(live.concurrent.length, 1);
  });

  it("THE BUG: 2 agents + 1 pending Task must stay at 3 not stick at 2", () => {
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now,
      },
      operations: {
        toolu_writer: {
          id: "toolu_writer",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 3_000,
        },
        toolu_searcher: {
          id: "toolu_searcher",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 2_000,
        },
        toolu_shell: {
          id: "toolu_shell",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: "general-purpose",
          since: now - 1_000,
        },
        agent_writer: {
          id: "agent_writer",
          kind: "agent",
          tool: "Write",
          verb: "writing",
          target: "a.ts",
          since: now,
        },
        agent_searcher: {
          id: "agent_searcher",
          kind: "agent",
          tool: "Grep",
          verb: "searching",
          target: null,
          since: now - 100,
        },
      },
    });
    const live = mergeClaudeLive([parent], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 3);
    assert.equal(live.concurrent.length, 2, "focus shows hooked agents only");
  });

  it("THE BUG: quiet orphan Task mid-sleep must stay in the party", () => {
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      startedAt: now - 10_000,
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now,
      },
    });
    const writer = side({
      sessionId: "task-writer",
      pid: null,
      runtime: "ide",
      cwd: null,
      startedAt: now - 9_000,
      // updatedAt past CLAUDE_ORPHAN_CLUSTER_MS — must still stay via startedAt window.
      updatedAt: now - 20_000,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "agent1-a.ts",
        since: now - 20_000,
      },
    });
    const searcher = side({
      sessionId: "task-searcher",
      pid: null,
      runtime: "ide",
      cwd: null,
      startedAt: now - 9_500,
      updatedAt: now - 100,
      activity: {
        tool: "Grep",
        verb: "searching",
        target: null,
        since: now - 100,
      },
    });
    const shell = side({
      sessionId: "task-shell",
      pid: null,
      runtime: "ide",
      cwd: null,
      startedAt: now - 8_500,
      updatedAt: now - 18_000,
      activity: {
        tool: null,
        verb: "thinking",
        target: null,
        since: now - 18_000,
      },
    });
    const live = mergeClaudeLive([parent, writer, searcher, shell], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 4);
    assert.equal(live.concurrent.length, 4, live.concurrent.map((a) => a.sessionId).join(","));
  });

  it("prefers agent_id rows over parent Task placeholders once subagents hook", () => {
    const parent = side({
      sessionId: "ide-parent",
      pid: null,
      runtime: "ide",
      cwd: folder,
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "agent1-a.ts",
        since: now,
      },
      operations: {
        toolu_task1: {
          id: "toolu_task1",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: null,
          since: now - 5_000,
        },
        agent_writer: {
          id: "agent_writer",
          kind: "agent",
          tool: "Write",
          verb: "writing",
          target: "agent1-a.ts",
          since: now,
        },
        agent_searcher: {
          id: "agent_searcher",
          kind: "agent",
          tool: "Grep",
          verb: "searching",
          target: null,
          since: now - 500,
        },
        agent_shell: {
          id: "agent_shell",
          kind: "agent",
          tool: "Bash",
          verb: "running a command",
          target: "sleep",
          since: now - 200,
        },
      },
    });
    const live = mergeClaudeLive([parent], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.partyCount, 3);
    assert.equal(live.concurrent.length, 3);
    assert.ok(live.concurrent.every((a) => a.sessionId.includes("agent_")));
  });

  it("IDE party must not adopt orphans when another project is also busy", () => {
    const here = side({
      sessionId: "here",
      pid: null,
      runtime: "ide",
      cwd: folder,
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now,
      },
    });
    const otherRooted = side({
      sessionId: "other-root",
      pid: null,
      runtime: "ide",
      cwd: "D:/Projects/Other",
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "b.ts",
        since: now,
      },
    });
    const ambiguousOrphan = side({
      sessionId: "whose-task",
      pid: null,
      runtime: "ide",
      cwd: null,
      updatedAt: now,
      activity: {
        tool: "Bash",
        verb: "running a command",
        target: "sleep",
        since: now,
      },
    });
    const live = mergeClaudeLive([here, otherRooted, ambiguousOrphan], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.concurrent.length, 1);
    assert.equal(live.concurrent[0]?.sessionId, "here");
  });

  it("THE BUG: short-tool activity expires after hold so writing does not stick until Stop", () => {
    // PostToolUse removes the op but keeps Write activity; after TOOL_HOLD_MS
    // from since → thinking. updatedAt may stay fresh via statusline.
    const writer = side({
      sessionId: "writer",
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now - TOOL_HOLD_MS - 5_000,
      },
      operations: {},
    });
    const live = mergeClaudeLive([writer], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.activity?.tool, null);
    assert.equal(live.activity?.verb, "thinking");
  });

  it("THE BUG: statusline-fresh updatedAt does not expire an in-flight short tool", () => {
    const writer = side({
      sessionId: "writer",
      updatedAt: now,
      activity: {
        tool: "Write",
        verb: "writing",
        target: "a.ts",
        since: now - TOOL_HOLD_MS - 5_000,
      },
      operations: {
        toolu_w: {
          id: "toolu_w",
          kind: "tool",
          tool: "Write",
          verb: "writing",
          target: "a.ts",
          since: now - TOOL_HOLD_MS - 5_000,
        },
      },
    });
    const live = mergeClaudeLive([writer], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.activity?.tool, "Write");
    assert.equal(live.concurrent.length, 1);
  });

  it("THE BUG: stacked finished short-tool ops do not become N party slots", () => {
    // Old bridge left every Write/Grep row in operations for the whole turn.
    // expire must not map them to N thinking agents.
    const stacked = side({
      sessionId: "seq",
      updatedAt: now,
      activity: {
        tool: "Grep",
        verb: "searching",
        target: "foo",
        since: now - 100,
      },
      operations: {
        toolu_w: {
          id: "toolu_w",
          kind: "tool",
          tool: "Write",
          verb: "writing",
          target: "a.ts",
          since: now - TOOL_HOLD_MS - 8_000,
        },
        toolu_g: {
          id: "toolu_g",
          kind: "tool",
          tool: "Grep",
          verb: "searching",
          target: "foo",
          since: now - 100,
        },
      },
    });
    assert.equal(claudeSidecarPartySlots(stacked), 2);
    // After hold, bridge should have removed toolu_w; with both still present
    // party is 2 — clearToolOps / PostToolUse remove is what fixes production.
    // Mapping to thinking would still be 2 busy rows; ensure Grep stays one focus.
    const live = mergeClaudeLive([stacked], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.activity?.tool, "Grep");
  });
});
