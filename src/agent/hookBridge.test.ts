import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { applyHookEvent } from "./hookBridge.js";

const base = { conversation_id: "c1", model: "gpt-test" };

describe("applyHookEvent", () => {
  it("starts a session with no operations", () => {
    const out = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1000, 42);
    assert.ok(out && out !== "delete");
    assert.equal(out.conversationId, "c1");
    assert.equal(out.operations.length, 0);
    assert.equal(out.pid, 42);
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

  it("holds the tool through postToolUse", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
    assert.ok(state && state !== "delete");
    state = applyHookEvent(
      state,
      { ...base, hook_event_name: "preToolUse", tool_name: "Read", tool_input: { file_path: "/w/a.ts" } },
      2,
      1,
    );
    assert.ok(state && state !== "delete");
    const held = applyHookEvent(
      state,
      { ...base, hook_event_name: "postToolUse", tool_name: "Read" },
      3,
      1,
    );
    assert.ok(held && held !== "delete");
    assert.equal(held.operations[0]!.tool, "Read");
    assert.equal(held.operations[0]!.target, "a.ts");
  });

  it("switches to thinking on stop", () => {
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
    assert.equal(state.operations[0]!.verb, "thinking");
    assert.equal(state.operations[0]!.phase, "thinking");
  });

  it("tracks parallel subagents", () => {
    let state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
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
      1,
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
      1,
    );
    assert.ok(state && state !== "delete");
    assert.equal(state.operations.length, 2);
    assert.ok(state.operations.every((o) => o.kind === "subagent"));
  });

  it("deletes on sessionEnd", () => {
    const state = applyHookEvent(null, { ...base, hook_event_name: "sessionStart" }, 1, 1);
    assert.ok(state && state !== "delete");
    assert.equal(applyHookEvent(state, { ...base, hook_event_name: "sessionEnd" }), "delete");
  });
});
