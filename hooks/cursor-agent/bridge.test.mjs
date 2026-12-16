import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, after } from "node:test";
import {
  applyPayload,
  isPermissionEvent,
  pathFor,
  sanitizeSubagentId,
  targetOf,
} from "./bridge.mjs";

const bridgePath = fileURLToPath(new URL("./bridge.mjs", import.meta.url));

const dir = mkdtempSync(join(tmpdir(), "c2d-agent-"));
process.env.CURSOR_ULTIMATE_RP_STATE_DIR = dir;

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function readSidecar(conversationId) {
  return JSON.parse(readFileSync(pathFor(conversationId), "utf8"));
}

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
    const raw = readSidecar("conv1");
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
    const raw = readSidecar("conv2");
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
    const raw = readSidecar("conv3");
    assert.equal(raw.operations[0].target, null);
  });

  it("keeps a fresh tool through afterAgentThought", () => {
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
    const raw = readSidecar("conv4");
    assert.equal(raw.operations[0].tool, "Shell");
  });

  it("THE BUG: afterShellExecution clears cancelled/finished Shell from Discord", () => {
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv_shell_cancel",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "beforeShellExecution",
      conversation_id: "conv_shell_cancel",
      tool_input: { command: "sleep 999" },
      cwd: "/w",
    });
    assert.equal(readSidecar("conv_shell_cancel").operations[0].tool, "Shell");
    applyPayload({
      hook_event_name: "afterShellExecution",
      conversation_id: "conv_shell_cancel",
      cwd: "/w",
    });
    const raw = readSidecar("conv_shell_cancel");
    assert.equal(raw.operations[0].phase, "thinking");
    assert.equal(raw.operations[0].tool, null);
  });

  it("postToolUse for Shell also clears running command (not only short tools)", () => {
    applyPayload({
      hook_event_name: "sessionStart",
      conversation_id: "conv_shell_post",
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "preToolUse",
      conversation_id: "conv_shell_post",
      tool_name: "Shell",
      tool_input: { command: "sleep 999" },
      cwd: "/w",
    });
    applyPayload({
      hook_event_name: "postToolUse",
      conversation_id: "conv_shell_post",
      tool_name: "Shell",
      cwd: "/w",
    });
    const raw = readSidecar("conv_shell_post");
    assert.equal(raw.operations[0].phase, "thinking");
  });

  it("subagentStop without id retires a worker but never :main; sanitizes ids", () => {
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
    const raw = readSidecar("conv5");
    assert.equal(raw.operations.length, 1);
    assert.equal(raw.operations[0].id, "conv5:main");
  });

  it("classifies permission events", () => {
    assert.equal(isPermissionEvent("preToolUse"), true);
    assert.equal(isPermissionEvent("beforeShellExecution"), true);
    assert.equal(isPermissionEvent("beforeReadFile"), true);
    assert.equal(isPermissionEvent("beforeTabFileRead"), true);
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
    assert.equal(
      targetOf({ hook_event_name: "beforeShellExecution", command: "sk-live-abc123" }, "Shell"),
      null,
    );
  });

  it("normalizes lowercase mcp: tools on preToolUse", () => {
    assert.equal(targetOf({ hook_event_name: "preToolUse" }, "mcp:browser_navigate"), "browser_navigate");
  });

  it("collapses Cursor dump image paths to a human target", () => {
    assert.equal(
      targetOf(
        {
          hook_event_name: "preToolUse",
          tool_input: {
            path: "C:\\Users\\Jeff\\.cursor\\projects\\x\\assets\\image-976bb351-4b8a-42a6-863b-afb154c072de.png",
          },
        },
        "Write",
      ),
      "an image",
    );
  });

  it("uses stable hashed sidecar paths (no id collision / empty strip)", () => {
    const a = pathFor("a.b:c");
    const b = pathFor("a_b_c");
    assert.notEqual(a, b);
    assert.ok(pathFor("...!!!").endsWith(".json"));
  });

  it("removes the sidecar on sessionEnd", () => {
    for (const id of ["conv1", "conv2", "conv3", "conv4", "conv5"]) {
      applyPayload({ hook_event_name: "sessionEnd", conversation_id: id });
    }
    let missing = false;
    try {
      readFileSync(pathFor("conv1"));
    } catch {
      missing = true;
    }
    assert.equal(missing, true);
  });

  it("CLI entry writes a sidecar (main must run after const init)", () => {
    const payload = JSON.stringify({
      hook_event_name: "preToolUse",
      conversation_id: "cli-smoke",
      tool_name: "Write",
      tool_input: { path: "/w/cli-smoke.ts" },
      cwd: "/w",
      model: "test",
    });
    const result = spawnSync(process.execPath, [bridgePath], {
      input: payload,
      encoding: "utf8",
      env: { ...process.env, CURSOR_ULTIMATE_RP_STATE_DIR: dir },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(result.stdout.includes('"permission":"allow"'));
    const raw = JSON.parse(readFileSync(pathFor("cli-smoke"), "utf8"));
    assert.equal(raw.operations[0].tool, "Write");
    assert.equal(raw.operations[0].verb, "writing");
  });
});
