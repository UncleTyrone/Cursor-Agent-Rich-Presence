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
    parentConversationId: null,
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
  it("merges a parent with its linked children only", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5000,
      updatedAt: now - 100,
      operations: [
        op({ id: "parent:main", tool: "Read", category: "read" }),
        op({
          id: "parent:sub:w1",
          kind: "subagent",
          tool: "Task",
          target: "explore",
          category: "task",
        }),
      ],
    });
    const child = side({
      conversationId: "child",
      parentConversationId: "parent",
      startedAt: now - 1000,
      updatedAt: now,
      operations: [op({ id: "child:main", tool: "Shell", category: "shell" })],
    });
    const other = side({
      conversationId: "other-chat",
      startedAt: now - 9000,
      updatedAt: now - 50,
      operations: [op({ id: "other:main", tool: "Write", category: "write" })],
    });
    const merged = mergeLiveSidecars([child, parent, other], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "parent");
    // Parent subagent dropped when child exists; child's main kept; unrelated chat ignored.
    assert.equal(merged.operations.length, 2);
    assert.ok(merged.operations.some((o) => o.id === "parent:main"));
    assert.ok(merged.operations.some((o) => o.id === "child:main"));
    assert.equal(merged.operations.some((o) => o.id === "parent:sub:w1"), false);
    assert.equal(merged.operations.some((o) => o.id === "other:main"), false);
  });

  it("picks the most recently active family", () => {
    const old = side({
      conversationId: "old",
      updatedAt: now - 10_000,
      operations: [op({ id: "old:main" })],
    });
    const neu = side({
      conversationId: "new",
      updatedAt: now,
      operations: [op({ id: "new:main" })],
    });
    const merged = mergeLiveSidecars([old, neu], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "new");
  });

  it("treats self-referential parent ids as roots", () => {
    const parent = side({
      conversationId: "parent",
      parentConversationId: "parent",
      updatedAt: now - 100,
      operations: [
        op({ id: "parent:main" }),
        op({
          id: "parent:sub:w1",
          kind: "subagent",
          tool: "Task",
          category: "task",
        }),
      ],
    });
    const child = side({
      conversationId: "worker",
      parentConversationId: "parent",
      cwd: "/w",
      startedAt: now - 500,
      updatedAt: now,
      operations: [op({ id: "worker:main" })],
    });
    const merged = mergeLiveSidecars([parent, child], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "parent");
    assert.equal(merged.parentConversationId, null);
    assert.ok(merged.operations.some((o) => o.id === "worker:main"));
    assert.equal(merged.operations.some((o) => o.id === "parent:sub:w1"), false);
  });

  it("does not merge an unlinked peer chat into a Task parent", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 60_000,
      updatedAt: now,
      operations: [
        op({ id: "parent:main" }),
        op({
          id: "parent:sub:w1",
          kind: "subagent",
          tool: "Task",
          category: "task",
          since: now - 1000,
        }),
      ],
    });
    const peer = side({
      conversationId: "peer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 500,
      updatedAt: now,
      operations: [op({ id: "peer:main", tool: "Read", category: "read" })],
    });
    const merged = mergeLiveSidecars([parent, peer], now);
    assert.ok(merged);
    assert.equal(merged.operations.some((o) => o.id === "peer:main"), false);
    assert.equal(merged.operations.some((o) => o.id === "parent:sub:w1"), true);
    // Fresher peer wins as its own family when it has newer activity.
    const fresher = mergeLiveSidecars(
      [parent, { ...peer, updatedAt: now + 1 }],
      now,
    );
    assert.ok(fresher);
    assert.equal(fresher.conversationId, "peer");
    assert.equal(fresher.operations.some((o) => o.id === "parent:main"), false);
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
