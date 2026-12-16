import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { agentLive, agentOp, config, editor, live, now, snapshot } from "../testing/fixtures.js";
import { isClaudeBusy, isCursorAgentActive, select } from "./select.js";

describe("select priority", () => {
  it("prefers busy Claude Code over busy Cursor Agent", () => {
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

  it("treats mid-turn thinking as Cursor Agent (postToolUse gap)", () => {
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
    assert.equal(isCursorAgentActive(thinkingOnly, config), true);
    assert.equal(select(thinkingOnly, config), "cursorAi");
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

  it("does not treat Task-only delegating as Cursor Agent", () => {
    const s = snapshot({
      editor: editor(),
      lastInputAt: now,
      cursorHooksInstalled: true,
      cursorAgentLive: agentLive({
        operations: [
          agentOp({
            tool: "Task",
            verb: "delegating",
            target: "generalPurpose",
            category: "task",
          }),
        ],
      }),
    });
    assert.equal(isCursorAgentActive(s, config), false);
    assert.equal(select(s, config), "editing");
  });

  it("still counts mid-turn thinking as busy when activity.thinking is hidden", () => {
    const thinkingOff = {
      ...config,
      activity: { ...config.activity, thinking: false },
    };
    const s = snapshot({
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
    assert.equal(isCursorAgentActive(s, thinkingOff), true);
    assert.equal(select(s, thinkingOff), "cursorAi");
  });
});

describe("busy switching between Claude and Cursor Agent", () => {
  it("treats Claude mid-turn thinking as busy", () => {
    const s = snapshot({
      editor: editor(),
      claudeLive: live({
        activity: { tool: null, verb: "thinking", target: null },
      }),
    });
    assert.equal(isClaudeBusy(s), true);
    assert.equal(select(s, config), "claudeCode");
  });

  it("ignores Claude null activity (Stop cleared) so Cursor Agent can take the card", () => {
    const s = snapshot({
      editor: editor(),
      lastInputAt: now,
      claudeLive: live({ activity: null }),
      cursorAgentLive: agentLive({
        operations: [
          agentOp({
            tool: "Write",
            verb: "writing",
            target: "a.ts",
            category: "write",
          }),
        ],
      }),
      cursorHooksInstalled: true,
    });
    assert.equal(isClaudeBusy(s), false);
    assert.equal(select(s, config), "cursorAi");
  });

  it("returns to editing when Claude Stop cleared and Cursor is idle", () => {
    const s = snapshot({
      editor: editor(),
      lastInputAt: now,
      claudeLive: live({ activity: null }),
      cursorAgentLive: agentLive({ operations: [] }),
      cursorHooksInstalled: true,
    });
    assert.equal(isClaudeBusy(s), false);
    assert.equal(select(s, config), "editing");
  });

  it("THE BUG: idleBehavior ignore keeps editing instead of Idle card", () => {
    const s = snapshot({
      editor: editor(),
      lastInputAt: now - 600_000,
    });
    const ignore = { ...config, idleBehavior: "ignore" as const };
    assert.equal(select(s, config), "idle");
    assert.equal(select(s, ignore), "editing");
  });

  it("keeps Claude when it has a real tool even if Cursor is also busy", () => {
    const s = snapshot({
      editor: editor(),
      claudeLive: live({
        activity: { tool: "Write", verb: "writing", target: "b.ts" },
      }),
      cursorAgentLive: agentLive(),
      cursorHooksInstalled: true,
    });
    assert.equal(isClaudeBusy(s), true);
    assert.equal(select(s, config), "claudeCode");
  });

  it("uses terminal Claude sessions only when there is no sidecar", () => {
    const withSessions = snapshot({
      editor: editor(),
      claudeCode: { sessions: 1, since: now },
      claudeLive: null,
    });
    assert.equal(isClaudeBusy(withSessions), true);
    assert.equal(select(withSessions, config), "claudeCode");

    const idleSidecar = snapshot({
      editor: editor(),
      claudeCode: { sessions: 1, since: now },
      claudeLive: live({ activity: null }),
    });
    assert.equal(isClaudeBusy(idleSidecar), false);
    assert.equal(select(idleSidecar, config), "editing");
  });
});
