import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, after } from "node:test";
import { applyPayload, isPermissionEvent, sanitizeSubagentId, targetOf } from "./bridge.mjs";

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

  it("does not treat afterAgentThought as thinking", () => {
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv4",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "preToolUse",
      conversation_id: "conv4",
      tool_name: "Shell",
      tool_input: { command: "npm test" },
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "afterAgentThought",
      conversation_id: "conv4",
      cwd: "/w",
    });
    const raw = JSON.parse(readFileSync(join(dir, "agent-sessions", "conv4.json"), "utf8"));
    assert.equal(raw.operations[0].tool, "Shell");
    assert.equal(raw.operations[0].phase, "running");
  });

  it("subagentStop without id leaves main alone; sanitizes ids", () => {
    assert.equal(sanitizeSubagentId("s1\n"), "s1");
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv5",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "preToolUse",
      conversation_id: "conv5",
      tool_name: "Read",
      tool_input: { file_path: "/w/a.ts" },
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "subagentStart",
      conversation_id: "conv5",
      subagent_id: "worker\n",
      subagent_type: "explore",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "subagentStop",
      conversation_id: "conv5",
      cwd: "/w",
    });
    let raw = JSON.parse(readFileSync(join(dir, "agent-sessions", "conv5.json"), "utf8"));
    assert.equal(raw.operations.length, 2);
    applyPayload({
      hook_event_name: "subagentStop",
      conversation_id: "conv5",
      subagent_id: "worker",
      cwd: "/w",
    });
    raw = JSON.parse(readFileSync(join(dir, "agent-sessions", "conv5.json"), "utf8"));
    assert.equal(raw.operations.length, 1);
    assert.equal(raw.operations[0].id, "conv5:main");
  });

  it("classifies permission events", () => {
    assert.equal(isPermissionEvent("preToolUse"), true);
    assert.equal(isPermissionEvent("beforeShellExecution"), true);
    assert.equal(isPermissionEvent("postToolUse"), false);
    assert.equal(isPermissionEvent("stop"), false);
  });

  it("collapses secret-shaped shell targets to the binary", () => {
    assert.equal(
      targetOf(
        { hook_event_name: "beforeShellExecution", command: "npm token create" },
        "Shell",
      ),
      "npm",
    );
    assert.equal(
      targetOf({ hook_event_name: "beforeShellExecution", command: "gh secret set FOO" }, "Shell"),
      "gh",
    );
    assert.equal(
      targetOf({ hook_event_name: "beforeShellExecution", command: "npm run build" }, "Shell"),
      "npm run",
    );
  });

  it("removes the sidecar on sessionEnd", () => {
    for (const id of ["conv1", "conv2", "conv3", "conv4", "conv5"]) {
      applyPayload({ hook_event_name: "sessionEnd", conversation_id: id });
    }
    let missing = false;
    try {
      readFileSync(join(dir, "agent-sessions", "conv1.json"));
    } catch {
      missing = true;
    }
    assert.equal(missing, true);
  });
});
