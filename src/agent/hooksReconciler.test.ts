import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  HOOK_MARKER,
  hasOurHooks,
  reconcileHooksJson,
} from "./hooksReconciler.js";

describe("reconcileHooksJson", () => {
  it("preserves foreign hooks while adding ours", () => {
    const out = reconcileHooksJson(
      {
        version: 1,
        hooks: {
          afterFileEdit: [{ command: "other.sh" }],
        },
      },
      "C:\\\\bridge.mjs",
      true,
    );
    assert.equal(out.hooks!.afterFileEdit!.length, 2);
    assert.equal(out.hooks!.afterFileEdit![0]!.command, "other.sh");
    assert.equal(out.hooks!.afterFileEdit![1]!._cursorAgentRichPresence, HOOK_MARKER);
    assert.ok(out.hooks!.sessionStart);
  });

  it("removes only our hooks when disabled", () => {
    const enabled = reconcileHooksJson(null, "/bridge.mjs", true);
    const disabled = reconcileHooksJson(enabled, "/bridge.mjs", false);
    assert.equal(hasOurHooks(disabled), false);
    assert.deepEqual(disabled.hooks, {});
  });

  it("does not duplicate on re-reconcile", () => {
    const once = reconcileHooksJson(null, "/bridge.mjs", true);
    const twice = reconcileHooksJson(once, "/bridge.mjs", true);
    assert.equal(twice.hooks!.preToolUse!.length, 1);
  });

  it("registers Tab file hooks for activity.tab", () => {
    const out = reconcileHooksJson(null, "/bridge.mjs", true);
    assert.ok(out.hooks!.beforeTabFileRead?.some((e) => e._cursorAgentRichPresence === HOOK_MARKER));
    assert.ok(out.hooks!.afterTabFileEdit?.some((e) => e._cursorAgentRichPresence === HOOK_MARKER));
  });

  it("strips legacy cursor2discord, discord, and ultimate hook markers on reconcile", () => {
    const out = reconcileHooksJson(
      {
        version: 1,
        hooks: {
          preToolUse: [
            { command: "node legacy.mjs", _cursor2discord: "cursor2discord-agent" },
            {
              command: "node discord.mjs",
              _cursorDiscordRichPresence: "cursor-discord-rich-presence-agent",
            },
            {
              command: "node ultimate.mjs",
              _cursorUltimateRichPresence: "cursor-ultimate-rich-presence-agent",
            },
            { command: "other.sh" },
          ],
        },
      },
      "/bridge.mjs",
      true,
    );
    assert.equal(out.hooks!.preToolUse!.length, 2);
    assert.equal(out.hooks!.preToolUse![0]!.command, "other.sh");
    assert.equal(out.hooks!.preToolUse![1]!._cursorAgentRichPresence, HOOK_MARKER);
    assert.equal(out.hooks!.preToolUse!.some((e) => e._cursor2discord), false);
    assert.equal(out.hooks!.preToolUse!.some((e) => e._cursorDiscordRichPresence), false);
    assert.equal(out.hooks!.preToolUse!.some((e) => e._cursorUltimateRichPresence), false);
  });
});
