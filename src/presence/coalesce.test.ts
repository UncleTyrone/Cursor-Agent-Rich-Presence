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

  it("retains deferred when pending is empty (mid-flush)", () => {
    const state = coalescePending(
      { pending: undefined, deferred: act("Editing x.ts") },
      act("Cursor Agent — writing y.ts"),
    );
    assert.equal(state.pending?.details, "Cursor Agent — writing y.ts");
    assert.equal(state.deferred?.details, "Editing x.ts");
  });

  it("updates deferred follow-up when pending is empty and next is quieter", () => {
    const state = coalescePending(
      { pending: undefined, deferred: act("Editing a.ts") },
      act("Editing b.ts"),
    );
    assert.equal(state.pending, undefined);
    assert.equal(state.deferred?.details, "Editing b.ts");
  });

  it("on promote keeps the quietest deferred (does not drop Editing for Thinking)", () => {
    let state = coalescePending(
      { pending: undefined, deferred: undefined },
      act("Cursor Agent — thinking"),
    );
    state = coalescePending(state, act("Editing x.ts"));
    state = coalescePending(state, act("Cursor Agent — writing x.ts"));
    assert.equal(state.pending?.details, "Cursor Agent — writing x.ts");
    assert.equal(state.deferred?.details, "Editing x.ts");
  });

  it("ranks Claude AskUserQuestion / Skill / Task as tools", () => {
    assert.equal(activityRank(act("Claude Code — asking a question")), 50);
    assert.equal(activityRank(act("Claude Code — using a skill")), 50);
    assert.equal(activityRank(act("Claude Code — delegating to a subagent")), 50);
    assert.ok(
      activityRank(act("Claude Code — asking a question")) >
        activityRank(act("Claude Code — thinking")),
    );
  });
});
