import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { agentLive, config, editor, live, now, snapshot } from "../testing/fixtures.js";
import { isCursorAgentActive, select } from "./select.js";

describe("select priority", () => {
  it("prefers Claude Code over Cursor Agent", () => {
    const s = snapshot({
      editor: editor(),
      claudeLive: live(),
      cursorAgentLive: agentLive(),
      cursorHooksInstalled: true,
    });
    assert.equal(select(s, config), "claudeCode");
  });

  it("selects Cursor Agent when hooks report live ops", () => {
    const s = snapshot({
      editor: editor(),
      cursorAgentLive: agentLive(),
      cursorHooksInstalled: true,
    });
    assert.equal(select(s, config), "cursorAi");
  });

  it("does not treat heuristic as agent when hooks are installed", () => {
    const s = snapshot({
      editor: editor(),
      cursorHooksInstalled: true,
      cursorAi: { active: true, since: now, confidence: 1 },
    });
    assert.equal(isCursorAgentActive(s, config), false);
    assert.equal(select(s, config), "editing");
  });

  it("allows heuristic only when hooks are absent", () => {
    const s = snapshot({
      editor: editor(),
      cursorHooksInstalled: false,
      cursorAi: { active: true, since: now, confidence: 1 },
    });
    assert.equal(isCursorAgentActive(s, config), true);
    assert.equal(select(s, config), "cursorAi");
  });
});
