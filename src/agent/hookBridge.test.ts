import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { applyHookEvent } from "./hookBridge.js";

const base = { conversation_id: "c1", model: "gpt-test" };

describe("applyHookEvent", () => {
  it("starts a session with no operations and no pid by default", () => {
    const out = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1000);
    assert.ok(out && out !== "delete");
    assert.equal(out.conversationId, "c1");
    assert.equal(out.operations.length, 0);
    assert.equal(out.pid, null);
  });

  it("records a shell command safely", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1000, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "beforeShellExecution",
        command: "npm run build -- --watch",
      },
      2000,
      1,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.tool, "Shell");
    assert.equal(state.operations[0]!.target, "npm run");
  });

  it("ends Shell on afterShellExecution so cancelled commands do not stick", () => {
    let state = applyHookEvent(null, {
      ...base,
      hook_event_name: "beforeShellExecution",
      command: "npm test",
    }, 1) as NonNullable<ReturnType<typeof applyHookEvent>>;
    assert.equal(state.operations[0]?.tool, "Shell");
    state = applyHookEvent(
      state,
      { ...base, hook_event_name: "afterShellExecution", command: "npm test" },
      2,
    ) as NonNullable<ReturnType<typeof applyHookEvent>>;
    assert.equal(state.operations[0]?.phase, "thinking");
    assert.equal(state.operations[0]?.tool, null);
  });

  it("ends Shell on postToolUse (parity with installed bridge)", () => {
    let state = applyHookEvent(null, {
      ...base,
      hook_event_name: "preToolUse",
      tool_name: "Shell",
      tool_input: { command: "npm test" },
    }, 1) as NonNullable<ReturnType<typeof applyHookEvent>>;
    state = applyHookEvent(
      state,
      { ...base, hook_event_name: "postToolUse", tool_name: "Shell" },
      2,
    ) as NonNullable<ReturnType<typeof applyHookEvent>>;
    assert.equal(state.operations[0]?.phase, "thinking");
  });

  it("THE BUG: short tools stay on postToolUse so scan debounce still sees Write", () => {
    // Ending to thinking immediately left only thinking on disk after a
    // sub-second pre→post; 250ms fs.watch debounce never latched the tool.
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      { ...base, hook_event_name: "preToolUse", tool_name: "Write", tool_input: { file_path: "/w/a.ts" } },
      2,
      1,
    );
    assert.ok(state && state !== "delete");
    const held = applyHookEvent(
      state,
      { ...base, hook_event_name: "postToolUse", tool_name: "Write" },
      3,
      1,
    );
    assert.ok(held && held !== "delete");
    assert.equal(held.operations[0]!.tool, "Write");
    assert.equal(held.operations[0]!.verb, "writing");
  });

  it("records afterFileEdit as a write instead of thinking", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "afterFileEdit",
        file_path: "/w/edited.ts",
      },
      2,
      1,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.tool, "Write");
    assert.equal(state.operations[0]!.target, "edited.ts");
  });

  it("marks responding on afterAgentResponse", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(state, { ...base, hook_event_name: "afterAgentResponse" }, 2, 1);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.verb, "responding");
    assert.equal(state.operations[0]!.phase, "thinking");
  });

  it("preserves thinking since across afterAgentThought chunks", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(state, { ...base, hook_event_name: "afterAgentThought" }, 100, 1);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.since, 100);
    state = applyHookEvent(state, { ...base, hook_event_name: "afterAgentThought" }, 2500, 1);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.since, 100);
    state = applyHookEvent(state, { ...base, hook_event_name: "afterAgentResponse" }, 3000, 1);
    assert.ok(state && state !== "delete");
    // Verb change resets the timer.
    assert.equal(state.operations[0]!.since, 3000);
  });

  it("clears ops on stop so Discord does not show thinking between turns", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      { ...base, hook_event_name: "preToolUse", tool_name: "Write", tool_input: { file_path: "/w/x.ts" } },
      2,
      1,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(state, { ...base, hook_event_name: "stop" }, 3, 1);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 0);
  });

  it("tracks parallel subagents", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s1",
        subagent_type: "explore",
        is_parallel_worker: true,
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s2",
        subagent_type: "shell",
        is_parallel_worker: true,
      },
      3,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 2);
    assert.ok(state.operations.every((o) => o.kind === "subagent"));
  });

  it("drops the parent Task row when a subagent starts", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Task",
        tool_input: { subagent_type: "explore", prompt: "x" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.tool, "Task");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s1",
        subagent_type: "explore",
      },
      3,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 1);
    assert.equal(state.operations[0]!.kind, "subagent");
    assert.equal(state.operations[0]!.id, "c1:sub:s1");
  });

  it("subagentStop without id retires one subagent by type", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s1",
        subagent_type: "explore",
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s2",
        subagent_type: "shell",
      },
      3,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      { ...base, hook_event_name: "subagentStop", subagent_type: "explore" },
      4,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 1);
    assert.equal(state.operations[0]!.id, "c1:sub:s2");
  });

  it("normalizes bare beforeMCPExecution tools to MCP: prefix", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "beforeMCPExecution",
        tool_name: "browser_navigate",
      },
      2,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.tool, "MCP:browser_navigate");
    assert.equal(state.operations[0]!.category, "mcp");
    assert.equal(state.operations[0]!.verb, "using MCP");
  });

  it("does not overwrite :main as a subagent without subagent_id", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { file_path: "/w/a.ts" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Shell",
        tool_input: { command: "npm test" },
        is_parallel_worker: true,
      },
      3,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 1);
    assert.equal(state.operations[0]!.id, "c1:main");
    assert.equal(state.operations[0]!.kind, "main");
    assert.equal(state.operations[0]!.tool, "Shell");
  });

  it("replaces sequential main tools instead of stacking generation_id ops", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        generation_id: "g1",
        tool_name: "Read",
        tool_input: { file_path: "/w/a.ts" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      { ...base, hook_event_name: "postToolUse", generation_id: "g1", tool_name: "Read" },
      3,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.tool, "Read");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        generation_id: "g2",
        tool_name: "Write",
        tool_input: { file_path: "/w/b.ts" },
      },
      4,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 1);
    assert.equal(state.operations[0]!.id, "c1:main");
    assert.equal(state.operations[0]!.tool, "Write");
    assert.equal(state.operations[0]!.target, "b.ts");
  });

  it("clears main tools and subagents on stop", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        generation_id: "g1",
        tool_name: "Shell",
        tool_input: { command: "npm test" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s1",
        subagent_type: "explore",
      },
      3,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(state, { ...base, hook_event_name: "stop" }, 4);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 0);
  });

  it("keeps a fresh tool through afterAgentThought so Grep can replace Write", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Write",
        tool_input: { file_path: "/w/a-write.ts" },
      },
      2_000,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(state, { ...base, hook_event_name: "afterAgentThought" }, 2_100);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.tool, "Write");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Grep",
        tool_input: { pattern: "presence", path: "/w" },
      },
      2_200,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.tool, "Grep");
    assert.equal(state.operations[0]!.verb, "searching");
  });

  it("flips to thinking on afterAgentThought after the tool hold window", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Shell",
        tool_input: { command: "npm test" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(state, { ...base, hook_event_name: "afterAgentThought" }, 5_000);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.verb, "thinking");
  });

  it("postToolUseFailure without usable subagent_id flips :main to thinking, keeps workers", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Shell",
        tool_input: { command: "npm test" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s1",
        subagent_type: "explore",
      },
      3,
    );
    assert.ok(state && state !== "delete");
    // is_parallel_worker / junk id must not retire a live subagent placeholder.
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "postToolUseFailure",
        is_parallel_worker: true,
        subagent_id: "\n\n",
      },
      4,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.find((o) => o.id === "c1:main")?.verb, "thinking");
    assert.ok(state.operations.some((o) => o.id === "c1:sub:s1"));
  });

  it("subagentStop without subagent_id retires a worker but keeps :main", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { file_path: "/w/a.ts" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "subagentStart",
        subagent_id: "s1\n",
        subagent_type: "explore",
      },
      3,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.some((o) => o.id === "c1:sub:s1"), true);

    state = applyHookEvent(state, { ...base, hook_event_name: "subagentStop" }, 4);
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 1);
    assert.equal(state.operations[0]!.id, "c1:main");
  });

  it("redacts credential-shaped file basenames", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Read",
        tool_input: { file_path: "/w/secrets/api_key.txt" },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.target, null);
  });

  it("humanizes image/UUID dump paths like the installed bridge", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      {
        ...base,
        hook_event_name: "preToolUse",
        tool_name: "Write",
        tool_input: {
          file_path: "/tmp/image-976bb351-4b8a-42a6-863b-afb154c072de.png",
        },
      },
      2,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations[0]!.target, "an image");
  });

  it("deletes on sessionEnd", () => {
    const state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1);
    assert.ok(state && state !== "delete");
    assert.equal(applyHookEvent(state, { ...base, hook_event_name: "sessionEnd" }), "delete");
  });
});
