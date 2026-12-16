import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { activityRank, coalescePending } from "./coalesce.js";
import type { Activity } from "./build.js";

function act(details: string): Activity {
  return { type: 0, details };
}

describe("activityRank", () => {
  it("ranks tool work above thinking above editing", () => {
    assert.ok(activityRank(act("Cursor Agent — writing a.ts")) > activityRank(act("Cursor Agent — thinking")));
    assert.ok(activityRank(act("Cursor Agent — thinking")) > activityRank(act("Editing a.ts")));
    assert.ok(activityRank(act("Editing a.ts")) > activityRank(act("Idle")));
  });
});

describe("coalescePending", () => {
  it("keeps a short Write ahead of Editing that arrives before flush", () => {
    let state = coalescePending({ pending: undefined, deferred: undefined }, act("Cursor Agent — writing x.ts"));
    state = coalescePending(state, act("Editing x.ts"));
    assert.equal(state.pending?.details, "Cursor Agent — writing x.ts");
    assert.equal(state.deferred?.details, "Editing x.ts");
  });

  it("promotes a newer tool over thinking", () => {
    let state = coalescePending({ pending: undefined, deferred: undefined }, act("Cursor Agent — thinking"));
    state = coalescePending(state, act("Cursor Agent — running a command"));
    assert.equal(state.pending?.details, "Cursor Agent — running a command");
  });

  it("replaces same-tier pending with the newest", () => {
    let state = coalescePending({ pending: undefined, deferred: undefined }, act("Cursor Agent — writing a.ts"));
    state = coalescePending(state, act("Cursor Agent — writing b.ts"));
    assert.equal(state.pending?.details, "Cursor Agent — writing b.ts");
  });
});
