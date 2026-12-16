import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  AGENT_ABANDONED_RUNNING_MS,
  AGENT_HOOK_IDLE_MS,
  filterAgentSidecarsForWorkspace,
  isAgentSidecarLive,
  mergeLiveSidecars,
  PARALLEL_SPAWN_MS,
  PARTY_QUIET_CLEAR_MS,
  reapStaleSubagents,
  RUNNING_READ_STALE_MS,
  RUNNING_SHELL_STALE_MS,
  RUNNING_TOOL_STALE_MS,
  SUBAGENT_STALE_MS,
  TAB_STALE_MS,
  THINKING_STALE_MS,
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
      // Opened during the parent lifetime but well outside the co-spawn window
      // of the linked workers — must not join the party.
      startedAt: now - 120_000,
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
    // Different spawn eras — must not cluster; freshest family wins.
    const old = side({
      conversationId: "old",
      startedAt: now - 600_000,
      updatedAt: now - 10_000,
      operations: [op({ id: "old:main" })],
    });
    const neu = side({
      conversationId: "new",
      startedAt: now - 1_000,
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
        op({ id: "parent:main", tool: "Task", category: "task" }),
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
    // Real tools outrank Task placeholders — peer wins as its own family.
    const merged = mergeLiveSidecars([parent, peer], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "peer");
    assert.equal(merged.operations.some((o) => o.id === "parent:sub:w1"), false);
  });

  it("does not merge two unrelated long-lived chats that overlap briefly", () => {
    const chatA = side({
      conversationId: "chat-a",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 3_600_000,
      updatedAt: now - 50,
      operations: [
        op({
          id: "chat-a:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 50,
        }),
      ],
    });
    const chatB = side({
      conversationId: "chat-b",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 2_700_000,
      updatedAt: now,
      operations: [
        op({
          id: "chat-b:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now,
        }),
      ],
    });
    const merged = mergeLiveSidecars([chatA, chatB], now);
    assert.ok(merged);
    assert.equal(
      merged.operations.length,
      1,
      `unrelated chats must not form a false party, got ${merged.operations.map((o) => o.id).join(",")}`,
    );
  });

  it("does not party two chats started under a minute apart in the same folder", () => {
    const chatA = side({
      conversationId: "recent-a",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 45_000,
      updatedAt: now - 50,
      operations: [
        op({
          id: "recent-a:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 50,
        }),
      ],
    });
    const chatB = side({
      conversationId: "recent-b",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 20_000,
      updatedAt: now,
      operations: [
        op({
          id: "recent-b:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now,
        }),
      ],
    });
    const merged = mergeLiveSidecars([chatA, chatB], now);
    assert.ok(merged);
    assert.equal(
      merged.operations.length,
      1,
      `chats opened <60s apart must not false-party, got ${merged.operations.map((o) => o.id).join(",")}`,
    );
  });

  it("keeps unlinked workers when a linked family is also tool-busy", () => {
    const parent = side({
      conversationId: "parent",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 5_000,
      updatedAt: now - 100,
      operations: [op({ id: "parent:main", tool: "Task", category: "task" })],
    });
    const linked = side({
      conversationId: "linked-w",
      parentConversationId: "parent",
      cwd: "/w",
      startedAt: now - 4_000,
      updatedAt: now - 50,
      operations: [
        op({
          id: "linked-w:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 50,
        }),
      ],
    });
    const unlinked = side({
      conversationId: "orphan-w",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 3_500,
      updatedAt: now,
      operations: [
        op({
          id: "orphan-w:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now,
        }),
      ],
    });
    const merged = mergeLiveSidecars([parent, linked, unlinked], now);
    assert.ok(merged);
    assert.ok(
      merged.operations.some((o) => o.id === "linked-w:main"),
      "linked worker missing",
    );
    assert.ok(
      merged.operations.some((o) => o.id === "orphan-w:main"),
      "unlinked co-spawned worker must not be dropped when a linked family exists",
    );
  });

  it("does not absorb an unrelated singleton into a linked family mid-lifetime", () => {
    const parent = side({
      conversationId: "long-parent",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 600_000,
      updatedAt: now - 100,
      operations: [op({ id: "long-parent:main", tool: "Task", category: "task" })],
    });
    const linked = side({
      conversationId: "long-child",
      parentConversationId: "long-parent",
      cwd: "/w",
      startedAt: now - 590_000,
      updatedAt: now - 50,
      operations: [
        op({
          id: "long-child:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 50,
        }),
      ],
    });
    const stranger = side({
      conversationId: "stranger",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 30_000,
      updatedAt: now,
      operations: [
        op({
          id: "stranger:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now,
        }),
      ],
    });
    const merged = mergeLiveSidecars([parent, linked, stranger], now);
    assert.ok(merged);
    assert.equal(
      merged.operations.some((o) => o.id === "stranger:main"),
      false,
      "unrelated chat opened mid-parent-lifetime must not join linked party",
    );
  });

  it("THE BUG: unlinked Task workers (null parent) must combine for party size", () => {
    // Live sidecars from Discord multi-agent test: Cursor never stamped
    // parentConversationId on workers — each was its own family and merge
    // picked one → always "1 agent".
    const workerA = side({
      conversationId: "ba41689b",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 5_000,
      updatedAt: now - 100,
      operations: [
        op({
          id: "ba41689b:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now - 100,
        }),
      ],
    });
    const workerB = side({
      conversationId: "41b3c606",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 4_000,
      updatedAt: now,
      operations: [
        op({
          id: "41b3c606:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now,
        }),
      ],
    });
    const parentChat = side({
      conversationId: "dd5dad0f",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 60_000,
      updatedAt: now - 50,
      operations: [
        op({
          id: "dd5dad0f:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 50,
        }),
      ],
    });
    const merged = mergeLiveSidecars([parentChat, workerA, workerB], now);
    assert.ok(merged);
    assert.ok(
      merged.operations.length >= 2,
      `expected >=2 ops for parallel workers, got ${merged.operations.length}: ${merged.operations.map((o) => o.id).join(",")}`,
    );
    assert.ok(merged.operations.some((o) => o.id === "ba41689b:main"));
    assert.ok(merged.operations.some((o) => o.id === "41b3c606:main"));
  });

  it("THE BUG: party quiet leftover Write/Read must clear to null (not latch Editing away)", () => {
    // After all Task workers finish without stop, disk still has phase:running
    // Read/Write. Re-emitting that card same-hash-cleared deferred Editing.
    // startedAt outside spawn grace so quiet-clear still applies.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          verb: "writing",
          target: "agent1-b.ts",
          category: "write",
          since: now - 30_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 9_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "searcher:main",
          tool: "Read",
          verb: "reading",
          target: "agent1-a.ts",
          category: "read",
          since: now - 25_000,
        }),
      ],
    });
    assert.equal(mergeLiveSidecars([writer, searcher], now), null);
  });

  it("keeps a live Shell when the party is quiet (between-tool sleep)", () => {
    const shell = side({
      conversationId: "shell",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 5_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "shell:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now - 5_000,
        }),
      ],
    });
    const leftover = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 4_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 10_000,
        }),
      ],
    });
    const merged = mergeLiveSidecars([shell, leftover], now);
    assert.ok(merged);
    assert.equal(merged.operations.length, 1);
    assert.equal(merged.operations[0]?.tool, "Shell");
  });

  it("keeps a live MCP call when the party is quiet", () => {
    const mcp = side({
      conversationId: "mcp",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 5_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "mcp:main",
          tool: "MCP:browser_navigate",
          verb: "using MCP",
          category: "mcp",
          since: now - 5_000,
        }),
      ],
    });
    const leftover = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 4_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 10_000,
        }),
      ],
    });
    const merged = mergeLiveSidecars([mcp, leftover], now);
    assert.ok(merged, "in-flight MCP must survive partyQuiet");
    assert.equal(merged.operations.some((o) => o.category === "mcp"), true);
  });

  it("THE BUG: quiet in-flight Shell must not hand Discord to a post-quiet newcomer", () => {
    // Shell hooks silent ≥2s (npm test) still phase:running. Old legacyAllQuiet
    // treated it as a finished leftover and preferred an unrelated thinker.
    const shell = side({
      conversationId: "shell",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "shell:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now - 8_000,
        }),
      ],
    });
    const newChat = side({
      conversationId: "new-chat",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 400,
      updatedAt: now,
      operations: [
        op({
          id: "new-chat:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          since: now - 300,
        }),
      ],
    });
    const merged = mergeLiveSidecars([shell, newChat], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "shell");
    assert.ok(merged.operations.some((o) => o.tool === "Shell"));
    assert.equal(merged.conversationId === "new-chat", false);
  });

  it("THE BUG: party must not drop co-spawned workers during between-tool sleeps", () => {
    // Writer/searcher sleep 4–8s between hooks — old PARALLEL_CLUSTER_MS=3s
    // dropped quiet workers so Discord flapped 3→1→2 agents. Quiet short tools
    // expire to thinking (focus shows Shell only) but partyCount must stay 3.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 10_000,
      updatedAt: now - 7_000, // quiet for 7s (sleeping)
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 7_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 9_000,
      updatedAt: now - 5_000,
      operations: [
        op({
          id: "searcher:main",
          tool: "Grep",
          verb: "searching",
          category: "search",
          since: now - 5_000,
        }),
      ],
    });
    const shell = side({
      conversationId: "shell",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 8_500,
      updatedAt: now,
      operations: [
        op({
          id: "shell:main",
          tool: "Shell",
          verb: "running a command",
          category: "shell",
          since: now,
        }),
      ],
    });
    const merged = mergeLiveSidecars([writer, searcher, shell], now);
    assert.ok(merged);
    assert.equal(merged.partyCount, 3, "co-spawned peers must stay in the party");
    assert.ok(merged.operations.some((o) => o.tool === "Shell"));
  });

  it("THE BUG: thinking peer still counts while siblings run tools (no 3→2 flap)", () => {
    // Live disk: writer Write + searcher Read + shell thinking — old merge
    // required presence>=2 so the thinker fell out and Discord said 2 agents.
    const writer = side({
      conversationId: "cea753c0",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 5_000,
      updatedAt: now - 100,
      operations: [
        op({
          id: "cea753c0:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 100,
        }),
      ],
    });
    const searcher = side({
      conversationId: "75a758e4",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 4_500,
      updatedAt: now - 50,
      operations: [
        op({
          id: "75a758e4:main",
          tool: "Read",
          verb: "reading",
          category: "read",
          since: now - 50,
        }),
      ],
    });
    const shell = side({
      conversationId: "93c21229",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 4_000,
      updatedAt: now,
      operations: [
        op({
          id: "93c21229:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          since: now,
        }),
      ],
    });
    const merged = mergeLiveSidecars([writer, searcher, shell], now);
    assert.ok(merged);
    // Focus card drops thinking, but partyCount keeps the peer.
    assert.equal(merged.operations.some((o) => o.phase === "thinking"), false);
    assert.equal(merged.partyCount, 3);
  });

  it("THE BUG: spawn grace must not flash Editing while Task agents come online", () => {
    // First worker just started; quiet leftover would null the party without grace.
    const first = side({
      conversationId: "worker-1",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 1_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "worker-1:main",
          tool: "Write",
          category: "write",
          since: now - 5_000,
        }),
      ],
    });
    const merged = mergeLiveSidecars([first], now);
    assert.ok(merged, "spawn grace must keep the first agent visible");
    assert.ok(merged.operations.some((o) => o.tool === "Write"));
  });

  it("THE BUG: finished parallel party must clear to editing inside spawn window", () => {
    // All three done with leftover Write/Read; startedAt still within PARALLEL_SPAWN_MS.
    // Old grace blocked quiet-clear for 15s → Discord stuck on "3 agents".
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 5_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 8_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 4_500,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 400,
      operations: [
        op({
          id: "searcher:main",
          tool: "Read",
          category: "read",
          since: now - 7_000,
        }),
      ],
    });
    const shell = side({
      conversationId: "shell",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 4_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 300,
      operations: [
        op({
          id: "shell:main",
          tool: "Write",
          category: "write",
          since: now - 6_000,
        }),
      ],
    });
    assert.equal(
      mergeLiveSidecars([writer, searcher, shell], now),
      null,
      "done party must not stay latched for the full spawn window",
    );
  });

  it("THE BUG: post-done Write/Read/thinking must clear to editing (live disk)", () => {
    // Exact leftover shape after parallel LIVE TEST "DONE": writer Write running,
    // searcher Read running, shell thinking. Old quiet-clear kept thinkingAlive
    // and partyCount still counted Write/Read peers → Discord hung on 3 agents.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 30_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 9_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "searcher:main",
          tool: "Read",
          verb: "reading",
          category: "read",
          since: now - 25_000,
        }),
      ],
    });
    const shell = side({
      conversationId: "shell",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 8_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "shell:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          since: now - PARTY_QUIET_CLEAR_MS - 500,
        }),
      ],
    });
    assert.equal(
      mergeLiveSidecars([writer, searcher, shell], now),
      null,
      "done party with leftover file tools + thinking must go to editing",
    );
  });

  it("THE BUG: quiet leftover Write must not stick while a sibling is mid-turn thinking", () => {
    // Writer finished (skipped stop) with phase:running Write; searcher still
    // thinking and refreshing updatedAt. Old merge never partyQuiet'd → stale
    // "writing …" for up to AGENT_ABANDONED_RUNNING_MS.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          verb: "writing",
          category: "write",
          since: now - 30_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - PARALLEL_SPAWN_MS - 9_000,
      updatedAt: now - 100,
      operations: [
        op({
          id: "searcher:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          since: now - 5_000,
        }),
      ],
    });
    const merged = mergeLiveSidecars([writer, searcher], now);
    assert.ok(merged);
    assert.equal(merged.partyCount, 2);
    assert.equal(merged.operations.some((o) => o.tool === "Write"), false);
    assert.ok(merged.operations.some((o) => o.phase === "thinking" || o.category === "thinking"));
  });

  it("THE BUG: multi-agent mid-turn thinking must not flash Editing after quiet gap", () => {
    // Three agents only thinking, hooks quiet >PARTY_QUIET_CLEAR_MS. Solo-only
    // mid-turn keep returned null → Editing + dropped "3 agents" mid-reply.
    const thinker = (id: string, startedAgo: number) =>
      side({
        conversationId: id,
        parentConversationId: null,
        cwd: "/w",
        startedAt: now - PARALLEL_SPAWN_MS - startedAgo,
        updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
        operations: [
          op({
            id: `${id}:main`,
            tool: null,
            verb: "thinking",
            phase: "thinking",
            category: "thinking",
            since: now - PARTY_QUIET_CLEAR_MS - 500,
          }),
        ],
      });
    const merged = mergeLiveSidecars(
      [thinker("a", 10_000), thinker("b", 9_000), thinker("c", 8_000)],
      now,
    );
    assert.ok(merged, "quiet mid-turn thinkers must stay on Discord");
    assert.equal(merged.partyCount, 3);
    assert.ok(merged.operations.every((o) => o.phase === "thinking" || o.category === "thinking"));
  });

  it("THE BUG: 1 agent → Editing instead of 2 — empty spawn peer joins party", () => {
    // Co-spawned searcher sessionStart'd with no tools yet. Old merge ignored it
    // (presence 0), quiet-cleared writer → Editing instead of "2 agents".
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 5_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 4_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 1_000,
      updatedAt: now - 1_000,
      operations: [],
    });
    const merged = mergeLiveSidecars([writer, searcher], now);
    assert.ok(merged, "empty co-spawned peer must block Editing flash");
    assert.equal(merged.partyCount, 2, "show 2 agents while second Task is spawning");
    assert.ok(merged.operations.some((o) => o.tool === "Write"));
  });

  it("THE BUG: unrelated new sessionStart must not latch a finished party's leftover Write", () => {
    // Quick parallel run finishes inside PARALLEL_SPAWN_MS; leftovers quiet-clear
    // to Editing. A brand-new empty Agent chat used to join via spawnExtras
    // (startedAt still within 15s of the party) and re-latch stale Write.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 8_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 9_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "searcher:main",
          tool: "Read",
          category: "read",
          since: now - 7_000,
        }),
      ],
    });
    const newChat = side({
      conversationId: "new-chat",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 500,
      updatedAt: now - 500,
      operations: [],
    });
    assert.equal(
      mergeLiveSidecars([writer, searcher, newChat], now),
      null,
      "unrelated sessionStart must not keep a done party's leftovers",
    );
  });

  it("THE BUG: unrelated mid-turn thinking must not latch a finished party's leftovers", () => {
    // Same finished parallel party as the empty sessionStart case, but the new
    // chat is already thinking. startedAt clustering (not spawnExtras) used to
    // absorb it, demote leftover Write via hasFreshBusyPeer, and show partyCount
    // 3 with the old primary's demoted thinking instead of the new chat alone.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 8_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 9_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "searcher:main",
          tool: "Read",
          category: "read",
          since: now - 7_000,
        }),
      ],
    });
    const newChat = side({
      conversationId: "new-chat",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 500,
      updatedAt: now,
      operations: [
        op({
          id: "new-chat:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          since: now - 400,
        }),
      ],
    });
    const merged = mergeLiveSidecars([writer, searcher, newChat], now);
    assert.ok(merged, "new chat mid-turn thinking must stay visible");
    assert.equal(merged.conversationId, "new-chat");
    assert.equal(merged.partyCount, 1, "finished leftovers must not inflate partyCount");
    assert.ok(merged.operations.every((o) => o.phase === "thinking" || o.category === "thinking"));
    assert.equal(merged.operations.some((o) => o.tool === "Write" || o.tool === "Read"), false);
  });

  it("THE BUG: post-quiet newcomer tools must not re-cluster finished leftovers", () => {
    // After thinking-only prefer, the new chat's first Write used to flip
    // leftoversQuiet false (global max updatedAt), re-run clusterBySpawn, and
    // pull quiet leftover peers back in until abandon — inflated partyCount.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 8_000,
        }),
      ],
    });
    const searcher = side({
      conversationId: "searcher",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 9_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "searcher:main",
          tool: "Read",
          category: "read",
          since: now - 7_000,
        }),
      ],
    });
    const newChat = side({
      conversationId: "new-chat",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 500,
      updatedAt: now,
      operations: [
        op({
          id: "new-chat:main",
          tool: "Shell",
          category: "shell",
          since: now - 200,
        }),
      ],
    });
    const merged = mergeLiveSidecars([writer, searcher, newChat], now);
    assert.ok(merged, "new chat tool work must stay visible");
    assert.equal(merged.conversationId, "new-chat");
    assert.equal(merged.partyCount, 1, "quiet leftovers must not rejoin once newcomer is toolBusy");
    assert.ok(merged.operations.some((o) => o.tool === "Shell"));
    assert.equal(
      merged.operations.some((o) => o.id === "writer:main" || o.id === "searcher:main"),
      false,
    );
  });

  it("THE BUG: between-tool sleep must not hand the party to an unrelated newcomer", () => {
    // One co-spawned Write is quiet ≥2s while Shell is still fresh. A newer
    // chat that starts thinking must not win post-quiet prefer and drop the
    // live multi-agent run.
    const writer = side({
      conversationId: "writer",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 10_000,
      updatedAt: now - PARTY_QUIET_CLEAR_MS - 500,
      operations: [
        op({
          id: "writer:main",
          tool: "Write",
          category: "write",
          since: now - 8_000,
        }),
      ],
    });
    const shell = side({
      conversationId: "shell",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 9_000,
      updatedAt: now - 500,
      operations: [
        op({
          id: "shell:main",
          tool: "Shell",
          category: "shell",
          since: now - 4_000,
        }),
      ],
    });
    const newChat = side({
      conversationId: "new-chat",
      parentConversationId: null,
      cwd: "/w",
      startedAt: now - 400,
      updatedAt: now,
      operations: [
        op({
          id: "new-chat:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          since: now - 300,
        }),
      ],
    });
    const merged = mergeLiveSidecars([writer, shell, newChat], now);
    assert.ok(merged, "live co-spawned Shell party must stay visible");
    assert.ok(
      merged.conversationId === "writer" || merged.conversationId === "shell",
      "unrelated newcomer must not become primary over a live legacy peer",
    );
    assert.ok(merged.partyCount >= 2, "co-spawned party must keep multi-agent count");
    assert.ok(merged.operations.some((o) => o.tool === "Shell"));
    assert.equal(merged.conversationId === "new-chat", false);
  });

  it("prefers a real-tool family over a fresher Task-placeholder family", () => {
    const busy = side({
      conversationId: "busy",
      startedAt: now - 60_000,
      updatedAt: now - 5_000,
      operations: [op({ id: "busy:main" })],
    });
    const placeholders = side({
      conversationId: "placeholders",
      startedAt: now - 30_000,
      updatedAt: now,
      operations: [
        op({ id: "placeholders:main", tool: "Task", category: "task" }),
        op({
          id: "placeholders:sub",
          kind: "subagent",
          tool: "Task",
          category: "task",
        }),
      ],
    });
    const merged = mergeLiveSidecars([busy, placeholders], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "busy");
  });

  it("treats kind:subagent Shell/Read as real tools, not Task placeholders", () => {
    const workers = side({
      conversationId: "workers",
      startedAt: now - 60_000,
      updatedAt: now - 1_000,
      operations: [
        op({ id: "workers:main", tool: "Task", category: "task" }),
        op({
          id: "workers:sub:shell",
          kind: "subagent",
          tool: "Shell",
          category: "shell",
          target: "npm test",
        }),
        op({
          id: "workers:sub:read",
          kind: "subagent",
          tool: "Read",
          category: "read",
          target: "sidecar.ts",
        }),
      ],
    });
    const peer = side({
      conversationId: "peer",
      startedAt: now,
      updatedAt: now,
      operations: [op({ id: "peer:main", tool: "Grep", category: "search" })],
    });
    // Worker tools outrank a fresher lone main tool only when presence ties — here both rank 2,
    // so fresher peer wins; workers must still count as rank 2 (not lose to empty).
    const vsEmpty = mergeLiveSidecars(
      [
        workers,
        side({ conversationId: "empty", updatedAt: now, operations: [] }),
      ],
      now,
    );
    assert.ok(vsEmpty);
    assert.equal(vsEmpty.conversationId, "workers");
    assert.ok(vsEmpty.operations.some((o) => o.id === "workers:sub:shell"));
    assert.ok(vsEmpty.operations.some((o) => o.id === "workers:sub:read"));
    assert.equal(vsEmpty.operations.some((o) => o.tool === "Task"), false);

    // Unrelated roots that started far apart must not false-party — fresher wins.
    const vsPeer = mergeLiveSidecars([workers, peer], now);
    assert.ok(vsPeer);
    assert.equal(vsPeer.conversationId, "peer");
    assert.ok(vsPeer.operations.some((o) => o.id === "peer:main"));
    assert.equal(vsPeer.operations.some((o) => o.id === "workers:sub:shell"), false);
  });

  it("drops leftover Task placeholders when idle thinking remains", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5_000,
      updatedAt: now,
      operations: [
        op({
          id: "parent:main",
          tool: "Task",
          verb: "delegating to a subagent",
          category: "task",
        }),
        op({
          id: "parent:think",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
        op({
          id: "parent:sub:done",
          kind: "subagent",
          tool: "Task",
          category: "task",
        }),
      ],
    });
    const child = side({
      conversationId: "child",
      parentConversationId: "parent",
      startedAt: now - 1_000,
      updatedAt: now - 100,
      operations: [
        op({
          id: "child:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const merged = mergeLiveSidecars([parent, child], now);
    assert.ok(merged);
    assert.equal(merged.operations.some((o) => o.tool === "Task"), false);
    assert.equal(merged.operations.length, 1);
    assert.equal(merged.operations[0]?.id, "parent:think");
  });

  it("keeps Task-only ops in a single family before workers emit tools", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5_000,
      updatedAt: now,
      operations: [
        op({
          id: "parent:main",
          tool: "Task",
          verb: "delegating to a subagent",
          category: "task",
        }),
        op({
          id: "parent:sub:w1",
          kind: "subagent",
          tool: "Task",
          category: "task",
        }),
      ],
    });
    const merged = mergeLiveSidecars([parent], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "parent");
    assert.ok(merged.operations.some((o) => o.id === "parent:main"));
    assert.ok(merged.operations.some((o) => o.tool === "Task"));
  });

  it("prefers thinking over a fresher Task-only peer family", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5_000,
      updatedAt: now,
      operations: [
        op({
          id: "parent:main",
          tool: "Task",
          verb: "delegating to a subagent",
          category: "task",
        }),
        op({
          id: "parent:sub:w1",
          kind: "subagent",
          tool: "Task",
          category: "task",
        }),
      ],
    });
    const thinkingPeer = side({
      conversationId: "peer",
      startedAt: now - 60_000,
      updatedAt: now - 1_000,
      operations: [
        op({
          id: "peer:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const merged = mergeLiveSidecars([parent, thinkingPeer], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "peer");
    assert.equal(merged.operations[0]?.phase, "thinking");
  });

  it("keeps worker thinking when a Task-only parent has none", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5_000,
      updatedAt: now - 500,
      operations: [
        op({
          id: "parent:main",
          tool: "Task",
          verb: "delegating to a subagent",
          category: "task",
        }),
      ],
    });
    const worker = side({
      conversationId: "worker",
      parentConversationId: "parent",
      startedAt: now - 1_000,
      updatedAt: now,
      operations: [
        op({
          id: "worker:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const merged = mergeLiveSidecars([parent, worker], now);
    assert.ok(merged);
    assert.equal(merged.operations.length, 1);
    assert.equal(merged.operations[0]?.id, "worker:main");
    assert.equal(merged.operations.some((o) => o.tool === "Task"), false);
  });

  it("prefers a busy family over a fresher empty sessionStart", () => {
    const busy = side({
      conversationId: "busy",
      startedAt: now - 60_000,
      updatedAt: now - 5_000,
      operations: [op({ id: "busy:main" })],
    });
    const empty = side({
      conversationId: "empty",
      startedAt: now,
      updatedAt: now,
      operations: [],
    });
    const merged = mergeLiveSidecars([busy, empty], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "busy");
    assert.ok(merged.operations.some((o) => o.id === "busy:main"));
  });

  it("prefers thinking over a fresher Tab-only sidecar", () => {
    const thinking = side({
      conversationId: "thinking",
      startedAt: now - 60_000,
      updatedAt: now - 5_000,
      operations: [
        op({
          id: "thinking:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const tab = side({
      conversationId: "tab",
      startedAt: now,
      updatedAt: now,
      operations: [
        op({
          id: "tab:tab",
          tool: "TabWrite",
          category: "tab",
        }),
      ],
    });
    const merged = mergeLiveSidecars([thinking, tab], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "thinking");
  });

  it("prefers thinking over a fresher empty sessionStart", () => {
    const thinking = side({
      conversationId: "thinking",
      startedAt: now - 60_000,
      updatedAt: now - 5_000,
      operations: [
        op({
          id: "thinking:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const empty = side({
      conversationId: "empty",
      startedAt: now,
      updatedAt: now,
      operations: [],
    });
    const merged = mergeLiveSidecars([thinking, empty], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "thinking");
    assert.equal(merged.operations[0]?.phase, "thinking");
  });

  it("does not treat stale-only subagent rows as busy work", () => {
    const stale = side({
      conversationId: "stale",
      startedAt: now - 60_000,
      updatedAt: now - 1_000,
      operations: [
        op({
          id: "stale:sub",
          kind: "subagent",
          tool: "Task",
          category: "task",
          since: now - SUBAGENT_STALE_MS - 1,
        }),
      ],
    });
    const fresh = side({
      conversationId: "fresh",
      startedAt: now,
      updatedAt: now,
      operations: [
        op({
          id: "fresh:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const merged = mergeLiveSidecars([stale, fresh], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "fresh");
  });

  it("merges sibling workers when the parent sidecar is missing", () => {
    const w1 = side({
      conversationId: "w1",
      parentConversationId: "gone",
      startedAt: now - 2000,
      updatedAt: now - 100,
      operations: [op({ id: "w1:main", tool: "Read", category: "read" })],
    });
    const w2 = side({
      conversationId: "w2",
      parentConversationId: "gone",
      startedAt: now - 1000,
      updatedAt: now,
      operations: [op({ id: "w2:main" })],
    });
    const merged = mergeLiveSidecars([w1, w2], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "w1");
    assert.equal(merged.parentConversationId, null);
    assert.equal(merged.operations.length, 2);
    assert.ok(merged.operations.some((o) => o.id === "w1:main"));
    assert.ok(merged.operations.some((o) => o.id === "w2:main"));
  });

  it("drops parent thinking and Task while linked workers are still busy", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5000,
      updatedAt: now,
      operations: [
        op({
          id: "parent:main",
          tool: "Task",
          verb: "delegating to a subagent",
          category: "task",
        }),
        op({
          id: "parent:think",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const child = side({
      conversationId: "child",
      parentConversationId: "parent",
      startedAt: now - 1000,
      updatedAt: now,
      operations: [op({ id: "child:main" })],
    });
    const merged = mergeLiveSidecars([parent, child], now);
    assert.ok(merged);
    assert.equal(merged.operations.some((o) => o.phase === "thinking"), false);
    assert.equal(merged.operations.some((o) => o.tool === "Task"), false);
    assert.ok(merged.operations.some((o) => o.id === "child:main"));
  });

  it("drops thinking from a finished sibling while another worker is busy", () => {
    const parent = side({
      conversationId: "parent",
      startedAt: now - 5000,
      updatedAt: now - 1000,
      operations: [op({ id: "parent:main", tool: "Task", category: "task" })],
    });
    const done = side({
      conversationId: "done",
      parentConversationId: "parent",
      startedAt: now - 2000,
      updatedAt: now - 500,
      operations: [
        op({
          id: "done:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const busy = side({
      conversationId: "busy",
      parentConversationId: "parent",
      startedAt: now - 1500,
      updatedAt: now,
      operations: [op({ id: "busy:main" })],
    });
    const merged = mergeLiveSidecars([parent, done, busy], now);
    assert.ok(merged);
    assert.equal(merged.operations.some((o) => o.phase === "thinking"), false);
    assert.equal(merged.operations.some((o) => o.tool === "Task"), false);
    assert.ok(merged.operations.some((o) => o.id === "busy:main"));
  });

  it("includes nested descendants in a parent family", () => {
    const a = side({
      conversationId: "a",
      startedAt: now - 3000,
      updatedAt: now - 200,
      operations: [op({ id: "a:main", tool: "Read", category: "read" })],
    });
    const b = side({
      conversationId: "b",
      parentConversationId: "a",
      startedAt: now - 2000,
      updatedAt: now - 100,
      operations: [
        op({
          id: "b:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
        }),
      ],
    });
    const c = side({
      conversationId: "c",
      parentConversationId: "b",
      startedAt: now - 1000,
      updatedAt: now,
      operations: [op({ id: "c:main" })],
    });
    const merged = mergeLiveSidecars([a, b, c], now);
    assert.ok(merged);
    assert.equal(merged.conversationId, "a");
    assert.ok(merged.operations.some((o) => o.id === "a:main"));
    assert.ok(merged.operations.some((o) => o.id === "c:main"));
    assert.equal(merged.operations.some((o) => o.id === "b:main"), false);
  });
});

describe("reapStaleSubagents", () => {
  it("drops aged Task placeholder rows but keeps main", () => {
    const ops = [
      op({ id: "c1:main" }),
      op({
        id: "c1:sub:old",
        kind: "subagent",
        tool: "Task",
        since: now - SUBAGENT_STALE_MS - 1,
        category: "task",
      }),
      op({
        id: "c1:sub:fresh",
        kind: "subagent",
        tool: "Task",
        since: now - 1000,
        category: "task",
      }),
    ];
    const kept = reapStaleSubagents(ops, now);
    assert.equal(kept.length, 2);
    assert.ok(kept.some((o) => o.id === "c1:main"));
    assert.ok(kept.some((o) => o.id === "c1:sub:fresh"));
  });

  it("keeps long-running kind:subagent Shell/Read past the Task TTL", () => {
    const ops = [
      op({
        id: "c1:sub:shell",
        kind: "subagent",
        tool: "Shell",
        category: "shell",
        since: now - SUBAGENT_STALE_MS - 1,
      }),
    ];
    assert.equal(reapStaleSubagents(ops, now).length, 1);
  });

  it("drops aged tab ops quickly", () => {
    const ops = [
      op({
        id: "c1:main",
        tool: "TabWrite",
        category: "tab",
        since: now - TAB_STALE_MS - 1,
      }),
    ];
    assert.equal(reapStaleSubagents(ops, now).length, 0);
  });

  it("drops abandoned running Read/Grep that never got stop/postToolUse", () => {
    const ops = [
      op({
        id: "dead:main",
        tool: "Read",
        verb: "reading",
        target: "build.test.ts",
        category: "read",
        since: now - RUNNING_READ_STALE_MS - 1,
      }),
    ];
    assert.equal(reapStaleSubagents(ops, now).length, 0);
  });

  it("keeps a fresh running Read", () => {
    const ops = [
      op({
        id: "live:main",
        tool: "Read",
        verb: "reading",
        category: "read",
        since: now - 5_000,
      }),
    ];
    assert.equal(reapStaleSubagents(ops, now).length, 1);
  });

  it("keeps a write longer than a read of the same age", () => {
    const age = RUNNING_READ_STALE_MS + 1;
    const ops = [
      op({
        id: "r",
        tool: "Read",
        category: "read",
        since: now - age,
      }),
      op({
        id: "w",
        tool: "Write",
        category: "write",
        since: now - age,
      }),
    ];
    const kept = reapStaleSubagents(ops, now);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.id, "w");
  });

  it("keeps mid-turn thinking past 30s (long generations)", () => {
    const ops = [
      op({
        id: "c1:main",
        tool: null,
        verb: "thinking",
        phase: "thinking",
        category: "thinking",
        since: now - 60_000,
      }),
    ];
    assert.equal(reapStaleSubagents(ops, now).length, 1);
  });

  it("drops abandoned thinking after THINKING_STALE_MS", () => {
    const ops = [
      op({
        id: "c1:main",
        tool: null,
        verb: "thinking",
        phase: "thinking",
        category: "thinking",
        since: now - THINKING_STALE_MS - 1,
      }),
    ];
    assert.equal(reapStaleSubagents(ops, now).length, 0);
  });
});

describe("isAgentSidecarLive", () => {
  it("drops hook-idle sidecars with no remaining running ops", () => {
    const dead = side({
      updatedAt: now - AGENT_HOOK_IDLE_MS - 1,
      operations: [
        op({
          tool: "Read",
          category: "read",
          since: now - RUNNING_TOOL_STALE_MS - 1,
        }),
      ],
    });
    assert.equal(isAgentSidecarLive(dead, now), false);
  });

  it("keeps a long Shell even when hooks have been quiet past abandon window", () => {
    const live = side({
      updatedAt: now - AGENT_ABANDONED_RUNNING_MS - 1,
      operations: [op({ tool: "Shell", category: "shell", since: now - 60_000 })],
    });
    assert.equal(isAgentSidecarLive(live, now), true);
  });

  it("keeps a long MCP call even when hooks have been quiet past abandon window", () => {
    const live = side({
      updatedAt: now - AGENT_ABANDONED_RUNNING_MS - 1,
      operations: [
        op({
          tool: "MCP:browser_navigate",
          category: "mcp",
          verb: "using MCP",
          since: now - 60_000,
        }),
      ],
    });
    assert.equal(isAgentSidecarLive(live, now), true);
  });

  it("THE BUG: MCP uses Shell-length stale TTL (not 90s tool TTL)", () => {
    // Old runningStaleLimitMs gave MCP RUNNING_TOOL_STALE_MS → reap dropped the
    // op after 90s and abandon keep failed while the call was still running.
    const age = RUNNING_TOOL_STALE_MS + 60_000;
    assert.ok(age < RUNNING_SHELL_STALE_MS);
    const ops = [
      op({
        tool: "MCP:browser_navigate",
        category: "mcp",
        verb: "using MCP",
        since: now - age,
      }),
    ];
    assert.equal(reapStaleSubagents(ops, now).length, 1);
    const live = side({
      updatedAt: now - AGENT_ABANDONED_RUNNING_MS - 1,
      operations: ops,
    });
    assert.equal(isAgentSidecarLive(live, now), true);
  });

  it("THE BUG: drops finished Task Write/Read when hooks go quiet (no stop)", () => {
    // Workers skip stop; leftover phase:running Write stuck Discord on agent1-b.
    const stuck = side({
      updatedAt: now - AGENT_ABANDONED_RUNNING_MS - 1,
      operations: [
        op({
          id: "w:main",
          tool: "Write",
          verb: "writing",
          target: "agent1-b.ts",
          category: "write",
          since: now - 30_000,
        }),
      ],
    });
    assert.equal(isAgentSidecarLive(stuck, now), false);
  });

  it("keeps a Write that still has recent hook traffic (between-tool sleep)", () => {
    const live = side({
      updatedAt: now - 7_000, // under AGENT_ABANDONED_RUNNING_MS
      operations: [
        op({
          tool: "Write",
          category: "write",
          since: now - 7_000,
        }),
      ],
    });
    assert.equal(isAgentSidecarLive(live, now), true);
  });

  it("drops stale thinking when hooks have been quiet past abandon window", () => {
    const thinking = side({
      updatedAt: now - AGENT_ABANDONED_RUNNING_MS - 1,
      operations: [
        op({
          id: "c1:main",
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          since: now - 60_000,
        }),
      ],
    });
    assert.equal(isAgentSidecarLive(thinking, now), false);
  });
});

describe("filterAgentSidecarsForWorkspace", () => {
  it("keeps linked workers whose parent cwd matches even when worker cwd is null", () => {
    const parent = side({
      conversationId: "parent",
      cwd: "/w/app",
      operations: [op({ id: "parent:main", tool: "Task", category: "task" })],
    });
    const worker = side({
      conversationId: "worker",
      parentConversationId: "parent",
      cwd: null,
      operations: [op({ id: "worker:main" })],
    });
    const other = side({
      conversationId: "other",
      cwd: "/elsewhere",
      operations: [op({ id: "other:main" })],
    });
    const kept = filterAgentSidecarsForWorkspace([parent, worker, other], "/w/app");
    assert.equal(kept.length, 2);
    assert.ok(kept.some((s) => s.conversationId === "parent"));
    assert.ok(kept.some((s) => s.conversationId === "worker"));
    assert.equal(kept.some((s) => s.conversationId === "other"), false);
  });

  it("drops orphan null-cwd workers with no in-folder sibling (no cross-project leak)", () => {
    const w1 = side({
      conversationId: "w1",
      parentConversationId: "gone",
      cwd: null,
      operations: [op({ id: "w1:main" })],
    });
    const w2 = side({
      conversationId: "w2",
      parentConversationId: "gone",
      cwd: null,
      operations: [op({ id: "w2:main" })],
    });
    const foreign = side({
      conversationId: "foreign",
      parentConversationId: "gone",
      cwd: "/elsewhere",
      operations: [op({ id: "foreign:main" })],
    });
    const kept = filterAgentSidecarsForWorkspace([w1, w2, foreign], "/w/app");
    assert.equal(kept.length, 0);
  });

  it("keeps null-cwd missing-parent workers when a sibling has in-folder cwd", () => {
    const local = side({
      conversationId: "local",
      parentConversationId: "gone",
      cwd: "/w/app",
      operations: [op({ id: "local:main" })],
    });
    const orphan = side({
      conversationId: "orphan",
      parentConversationId: "gone",
      cwd: null,
      operations: [op({ id: "orphan:main" })],
    });
    const kept = filterAgentSidecarsForWorkspace([local, orphan], "/w/app");
    assert.equal(kept.length, 2);
    assert.ok(kept.some((s) => s.conversationId === "orphan"));
  });

  it("returns no sidecars when no workspace folder is open", () => {
    const live = side({ cwd: "/w/app", operations: [op({ id: "c:main" })] });
    assert.equal(filterAgentSidecarsForWorkspace([live], undefined).length, 0);
  });
});
