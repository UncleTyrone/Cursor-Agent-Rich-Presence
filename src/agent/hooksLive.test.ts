import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { hooksLiveEnabled } from "./hooksLive.js";

describe("hooksLiveEnabled", () => {
  it("requires both detectCursorAi and cursorAgentHooks", () => {
    assert.equal(hooksLiveEnabled({ detectCursorAi: true, cursorAgentHooks: true }), true);
    assert.equal(hooksLiveEnabled({ detectCursorAi: true, cursorAgentHooks: false }), false);
    assert.equal(hooksLiveEnabled({ detectCursorAi: false, cursorAgentHooks: true }), false);
    assert.equal(hooksLiveEnabled({ detectCursorAi: false, cursorAgentHooks: false }), false);
  });
});
