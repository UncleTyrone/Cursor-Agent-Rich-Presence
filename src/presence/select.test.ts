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

  it("ignores hooks sidecars with no visible operations", () => {
    const empty = snapshot({
      editor: editor(),
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({ operations: [] }),
    });
    assert.equal(isCursorAgentActive(empty, config), false);
    assert.equal(select(empty, config), "editing");

  });

  it("does not treat between-turn thinking as Cursor Agent", () => {
    const thinkingOnly = snapshot({
      editor: editor(),
      lastInputAt: now,
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({
        operations: [
          {
            id: "c1:main",
            parentId: null,
            kind: "main",
            tool: null,
            verb: "thinking",
            target: null,
            phase: "thinking",
            since: now,
            model: null,
            category: "thinking",
          },
        ],
      }),
    });
    assert.equal(isCursorAgentActive(thinkingOnly, config), false);
    assert.equal(select(thinkingOnly, config), "editing");
  });

  it("keeps editing for recent terminal-only activity even with no file editor", () => {
    const s = snapshot({
      editor: null,
      lastInputAt: now,
    });
    assert.equal(select(s, config), "editing");
  });

  it("selects idle when input has timed out, with or without an editor", () => {
    const s = snapshot({
      editor: null,
      lastInputAt: now - (config.idleTimeoutSeconds + 1) * 1000,
    });
    assert.equal(select(s, config), "idle");
  });

  it("keeps editing when an editor is sticky and input is recent", () => {
    const s = snapshot({
      editor: editor(),
      lastInputAt: now,
    });
    assert.equal(select(s, config), "editing");
  });

  it("does not treat Tab-only sidecars as Cursor Agent", () => {
    const s = snapshot({
      editor: editor(),
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({
        operations: [
          {
            id: "c1:tab",
            parentId: null,
            kind: "main",
            tool: "TabWrite",
            verb: "editing",
            target: "a.ts",
            phase: "running",
            since: now,
            model: null,
            category: "tab",
          },
        ],
      }),
    });
    assert.equal(isCursorAgentActive(s, config), false);
    assert.equal(select(s, config), "editing");
  });
});
