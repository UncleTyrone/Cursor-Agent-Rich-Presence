import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import type { AgentOperation } from "../agent/types.js";
import { applyToolHold, TOOL_HOLD_MS } from "./toolHold.js";

function op(overrides: Partial<AgentOperation> = {}): AgentOperation {
  return {
    id: "c1:main",
    parentId: null,
    kind: "main",
    tool: "Write",
    verb: "writing",
    target: "a-write.ts",
    phase: "running",
    since: 1_000,
    model: null,
    category: "write",
    ...overrides,
  };
}

describe("applyToolHold", () => {
  it("THE BUG: must not keep writing a-write.ts after a later Grep was missed", () => {
    // Scan 1: Write visible → hold latches Write for TOOL_HOLD_MS.
    let r = applyToolHold([op()], null, 1_000);
    assert.equal(r.hold?.ops[0]?.target, "a-write.ts");

    // Real world: Write→Grep→thinking often finishes in <500ms. Sidecar now
    // only has thinking; hold still has Write. Must not resurrect the Write.
    r = applyToolHold(
      [
        op({
          tool: null,
          verb: "thinking",
          target: null,
          phase: "thinking",
          category: "thinking",
          since: 1_200, // 200ms after Write — still a later tool cycle
        }),
      ],
      r.hold,
      1_250,
    );
    assert.notEqual(
      r.operations[0]?.tool,
      "Write",
      "stale Write hold must not mask a later search/explore that already finished",
    );
  });

  it("may keep a write only when thinking is the immediate end of THAT write", () => {
    let r = applyToolHold([op({ since: 1_000 })], null, 1_000);
    r = applyToolHold(
      [
        op({
          tool: null,
          verb: "thinking",
          target: null,
          phase: "thinking",
          category: "thinking",
          since: 1_050, // same tool just finished
        }),
      ],
      r.hold,
      1_100,
    );
    assert.equal(r.operations[0]?.tool, "Write");
  });

  it("clears the hold when ops are empty (stop)", () => {
    let r = applyToolHold([op()], null, 1000);
    r = applyToolHold([], r.hold, 1100);
    assert.equal(r.hold, null);
    assert.equal(r.operations.length, 0);
  });

  it("drops the hold after TOOL_HOLD_MS", () => {
    let r = applyToolHold([op()], null, 1000);
    r = applyToolHold(
      [
        op({
          tool: null,
          verb: "thinking",
          phase: "thinking",
          category: "thinking",
          target: null,
          since: 1000 + TOOL_HOLD_MS + 1,
        }),
      ],
      r.hold,
      1000 + TOOL_HOLD_MS + 1,
    );
    assert.equal(r.operations[0]?.verb, "thinking");
    assert.equal(r.hold, null);
  });

  it("THE BUG: must not resurrect Shell after afterShellExecution → thinking", () => {
    // Short echo/pwd finish inside SAME_TOOL_THINKING_MS; holding Shell undid
    // the end-long-running-tool fix and stuck Discord on "running a command".
    let r = applyToolHold(
      [
        op({
          tool: "Shell",
          verb: "running a command",
          target: "echo hi",
          category: "shell",
          since: 1_000,
        }),
      ],
      null,
      1_000,
    );
    assert.equal(r.hold, null, "Shell must not latch a coalesce hold");

    r = applyToolHold(
      [
        op({
          tool: null,
          verb: "thinking",
          target: null,
          phase: "thinking",
          category: "thinking",
          since: 1_050,
        }),
      ],
      r.hold,
      1_100,
    );
    assert.equal(r.operations[0]?.verb, "thinking");
    assert.notEqual(r.operations[0]?.tool, "Shell");
  });
});
