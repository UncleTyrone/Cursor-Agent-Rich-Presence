import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mergeClaudeLive, type ClaudeSidecarLike } from "./claudeMerge.js";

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
    const writer = side({
      sessionId: "agent-writer",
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
    assert.equal(live.concurrent.length, 3);
    assert.ok(live.concurrent.some((a) => a.verb === "writing"));
    assert.ok(live.concurrent.some((a) => a.verb === "searching"));
    assert.ok(live.concurrent.some((a) => a.tool === "Bash"));
  });

  it("does not adopt null-cwd orphans when no rooted session exists", () => {
    const orphan = side({
      sessionId: "orphan",
      cwd: null,
      activity: { tool: "Bash", verb: "running a command", target: "sleep", since: now },
    });
    assert.equal(mergeClaudeLive([orphan], folder, [], now, staleMs), null);
  });

  it("keeps a single busy session as concurrent length 1", () => {
    const one = side();
    const live = mergeClaudeLive([one], folder, [], now, staleMs);
    assert.ok(live);
    assert.equal(live.concurrent.length, 1);
    assert.equal(live.activity?.verb, "running a command");
  });
});
