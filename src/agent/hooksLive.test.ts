import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { hooksLiveEnabled } from "./hooksLive.js";

describe("hooksLiveEnabled", () => {
  it("requires detectCursorAi and either the setting or hooks still on disk", () => {
    assert.equal(hooksLiveEnabled({ detectCursorAi: true, cursorAgentHooks: true }), true);
    assert.equal(hooksLiveEnabled({ detectCursorAi: true, cursorAgentHooks: false }), false);
    assert.equal(hooksLiveEnabled({ detectCursorAi: false, cursorAgentHooks: true }), false);
    assert.equal(hooksLiveEnabled({ detectCursorAi: false, cursorAgentHooks: false }), false);
  });

  it("keeps watching when disable left hooks installed on disk", () => {
    assert.equal(
      hooksLiveEnabled({ detectCursorAi: true, cursorAgentHooks: false }, true),
      true,
    );
    assert.equal(
      hooksLiveEnabled({ detectCursorAi: false, cursorAgentHooks: false }, true),
      false,
    );
  });
});
