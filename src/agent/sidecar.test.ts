import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  mergeLiveSidecars,
  reapStaleSubagents,
  SUBAGENT_STALE_MS,
  type AgentSidecar,
} from "./sidecar.js";
import type { AgentOperation } from "./types.js";

const now = 1_000_000;

function op(overrides: Partial<AgentOperation> = {}): AgentOperation {
  return {
    id: "c1:main",
    parentId: null,
    kind: "main",
    tool: "Shell",
    verb: "running a command",
    target: "npm test",
    phase: "running",
    since: now,
    model: null,
    category: "shell",
    ...overrides,
  };
}

function side(overrides: Partial<AgentSidecar> = {}): AgentSidecar {
  return {
    version: 1,
    conversationId: "parent",
    pid: null,
    cwd: "/w",
    model: "gpt",
    startedAt: now - 1000,
    updatedAt: now,
    operations: [op()],
    ...overrides,
  };
}

describe("mergeLiveSidecars", () => {
  it("merges parent and child conversation ops", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5000,
      updatedAt: now - 100,
      operations: [op({ id: "parent:main", tool: "Read", category: "read" })],
    });
    const child = side({
      conversationId: "child",
      startedAt: now - 1000,
      updatedAt: now,
      operations: [
        op({
          id: "child:main",
          kind: "main",
          tool: "Shell",
          category: "shell",
        }),
      ],
    });
    const merged = mergeLiveSidecars([child, parent], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "parent");
    assert.equal(merged.operations.length, 2);
    assert.equal(merged.updatedAt, now);
  });
});

describe("reapStaleSubagents", () => {
  it("drops aged subagent rows but keeps main", () => {
    const ops = [
      op({ id: "c1:main" }),
      op({
        id: "c1:sub:old",
        kind: "subagent",
        since: now - SUBAGENT_STALE_MS - 1,
        category: "task",
      }),
      op({
        id: "c1:sub:fresh",
        kind: "subagent",
        since: now - 1000,
        category: "task",
      }),
    ];
    const kept = reapStaleSubagents(ops, now);
    assert.equal(kept.length, 2);
    assert.ok(kept.some((o) => o.id === "c1:main"));
    assert.ok(kept.some((o) => o.id === "c1:sub:fresh"));
  });
});
