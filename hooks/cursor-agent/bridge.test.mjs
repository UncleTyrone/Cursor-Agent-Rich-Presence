import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, after } from "node:test";
import { applyPayload } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "c2d-agent-"));
process.env.CURSOR2DISCORD_STATE_DIR = dir;

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("cursor agent bridge", () => {
  it("writes a shell op to a sidecar", () => {
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv1",
      model: "test-model",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "beforeShellExecution",
      conversation_id: "conv1",
      command: "npm test",
      cwd: "/w",
    });
    const raw = JSON.parse(readFileSync(join(dir, "agent-sessions", "conv1.json"), "utf8"));
    assert.equal(raw.operations[0].tool, "Shell");
    assert.equal(raw.operations[0].target, "npm test");
  });

  it("removes the sidecar on sessionEnd", () => {
    applyPayload({ hook_event_name: "sessionEnd", conversation_id: "conv1" });
    let missing = false;
    try {
      readFileSync(join(dir, "agent-sessions", "conv1.json"));
    } catch {
      missing = true;
    }
    assert.equal(missing, true);
  });
});
