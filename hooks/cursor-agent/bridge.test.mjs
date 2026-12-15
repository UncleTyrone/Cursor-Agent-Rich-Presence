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
  it("writes a shell op to a sidecar without a parent pid", () => {
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv1",
      model: "test-model",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "beforeShellExecution",
      conversation_id: "conv1",
      generation_id: "g1",
      command: "npm test",
      cwd: "/w",
    });
    const raw = JSON.parse(readFileSync(join(dir, "agent-sessions", "conv1.json"), "utf8"));
    assert.equal(raw.pid, null);
    assert.equal(raw.operations[0].tool, "Shell");
    assert.equal(raw.operations[0].target, "npm test");
    assert.equal(raw.operations[0].id, "conv1:main");
  });

  it("does not stack sequential tools across generation_ids", () => {
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv2",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "preToolUse",
      conversation_id: "conv2",
      generation_id: "g1",
      tool_name: "Read",
      tool_input: { file_path: "/w/a.ts" },
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "postToolUse",
      conversation_id: "conv2",
      generation_id: "g1",
      tool_name: "Read",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "preToolUse",
      conversation_id: "conv2",
      generation_id: "g2",
      tool_name: "Write",
      tool_input: { file_path: "/w/b.ts" },
      cwd: "/w",
    });
    const raw = JSON.parse(readFileSync(join(dir, "agent-sessions", "conv2.json"), "utf8"));
    assert.equal(raw.operations.length, 1);
    assert.equal(raw.operations[0].tool, "Write");
  });

  it("redacts credential-shaped file names", () => {
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv3",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "preToolUse",
      conversation_id: "conv3",
      tool_name: "Read",
      tool_input: { file_path: "/w/api_key.txt" },
      cwd: "/w",
    });
    const raw = JSON.parse(readFileSync(join(dir, "agent-sessions", "conv3.json"), "utf8"));
    assert.equal(raw.operations[0].target, null);
  });

  it("removes the sidecar on sessionEnd", () => {
    applyPayload({ hook_event_name: "sessionEnd", conversation_id: "conv1" });
    applyPayload({ hook_event_name: "sessionEnd", conversation_id: "conv2" });
    applyPayload({ hook_event_name: "sessionEnd", conversation_id: "conv3" });
    let missing = false;
    try {
      readFileSync(join(dir, "agent-sessions", "conv1.json"));
    } catch {
      missing = true;
    }
    assert.equal(missing, true);
  });
});
