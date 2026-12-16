import { strict as assert } from "node:assert";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { describe, it } from "node:test";
import {
  applyOperationPatch,
  fromHook,
  fromStatusLine,
  isIdeEntrypoint,
  matchIdeLock,
  merge,
  operationId,
  partyOperations,
  pathBelongsTo,
  pathFor,
  resolveHookIdentity,
  shouldRefreshCopy,
  statusLineText,
  targetOf,
} from "./bridge.mjs";

/**
 * The bridge's contract with the extension is the `activity` field, and the
 * whole of it is *when the field is absent*. `merge` writes only defined keys,
 * so "no activity key" means hold what's there and "activity: null" would wipe
 * it. Getting that backwards is invisible in a diff and very visible on the card.
 */

const base = { session_id: "s1", cwd: "/w" };

describe("activity lifecycle", () => {
  it("reports the tool on PreToolUse", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "PreToolUse",
      tool_name: "Edit",
      tool_input: { file_path: "/w/src/build.ts" },
      tool_use_id: "toolu_edit",
    });
    assert.deepEqual(
      { tool: out.activity.tool, verb: out.activity.verb, target: out.activity.target },
      { tool: "Edit", verb: "editing", target: "build.ts" },
    );
    assert.equal(out.operationPatch.upsert.id, "toolu_edit");
  });

  it("THE BUG: three parallel Task tool_use_ids stay as three party rows", () => {
    let ops = {};
    for (const id of ["toolu_w", "toolu_s", "toolu_sh"]) {
      const frag = fromHook({
        ...base,
        hook_event_name: "PreToolUse",
        tool_name: "Task",
        tool_input: { subagent_type: "general-purpose" },
        tool_use_id: id,
      });
      ops = applyOperationPatch(ops, frag.operationPatch);
    }
    assert.equal(partyOperations(ops).length, 3);
  });

  it("keys subagent tools by agent_id so they do not clobber the parent", () => {
    assert.equal(
      operationId({ agent_id: "agent_1", tool_use_id: "toolu_x" }),
      "agent_1",
    );
    const frag = fromHook({
      ...base,
      hook_event_name: "PreToolUse",
      agent_id: "agent_1",
      tool_name: "Write",
      tool_input: { file_path: "/w/a.ts" },
      tool_use_id: "toolu_x",
    });
    assert.equal(frag.operationPatch.upsert.kind, "agent");
    assert.equal(frag.operationPatch.upsert.id, "agent_1");
  });

  it("keeps Task placeholders on PostToolUse so party slots stay stable", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "PostToolUse",
      tool_name: "Task",
      tool_use_id: "toolu_task1",
    });
    assert.equal(out.activity, undefined);
    assert.equal(out.operationPatch, undefined);
  });

  it("THE BUG: short tools keep activity on PostToolUse (Discord coalesce)", () => {
    // Omit activity so merge keeps PreToolUse; remove the op so Write→Grep
    // does not stack into a false "N agents" party.
    const out = fromHook({
      ...base,
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_use_id: "toolu_edit",
    });
    assert.equal(out.activity, undefined, "omit activity so merge keeps PreToolUse tool");
    assert.deepEqual(out.operationPatch, { remove: "toolu_edit" });
  });

  it("THE BUG: subagent short tools end to thinking on PostToolUse", () => {
    // Leaving the agent Write op running stuck Discord on "writing X" mid-reply.
    const out = fromHook({
      ...base,
      hook_event_name: "PostToolUse",
      tool_name: "Write",
      tool_use_id: "toolu_w",
      agent_id: "agent_writer",
    });
    assert.equal(out.activity.verb, "thinking");
    assert.equal(out.operationPatch.upsert.kind, "agent");
    assert.equal(out.operationPatch.upsert.id, "agent_writer");
    assert.equal(out.operationPatch.upsert.tool, null);
    assert.equal(out.operationPatch.upsert.verb, "thinking");
  });

  it("THE BUG: PreToolUse clears prior short-tool ops (Cursor main-op parity)", () => {
    let ops = applyOperationPatch(
      {},
      fromHook({
        ...base,
        hook_event_name: "PreToolUse",
        tool_name: "Write",
        tool_input: { file_path: "/w/a.ts" },
        tool_use_id: "toolu_w",
      }).operationPatch,
    );
    ops = applyOperationPatch(
      ops,
      fromHook({
        ...base,
        hook_event_name: "PreToolUse",
        tool_name: "Grep",
        tool_input: { pattern: "foo" },
        tool_use_id: "toolu_g",
      }).operationPatch,
    );
    assert.deepEqual(Object.keys(ops), ["toolu_g"]);
  });

  it("ends real Bash/Shell to thinking so long commands do not stick", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      tool_use_id: "toolu_bash",
    });
    assert.equal(out.activity.verb, "thinking");
    assert.deepEqual(out.operationPatch, { remove: "toolu_bash" });
  });

  it("switches to thinking when a real Bash fails", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "PostToolUseFailure",
      tool_name: "Bash",
      tool_input: { command: "npm test" },
    });
    assert.equal(out.activity.verb, "thinking");
  });

  it("sleep Bash reports on PreToolUse like any other command", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "sleep 5" },
      tool_use_id: "toolu_sleep",
    });
    assert.equal(out.activity.tool, "Bash");
    assert.equal(out.activity.verb, "running a command");
    assert.equal(out.activity.target, "sleep");
  });

  it("sleep with trailing echo still reports on PreToolUse", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "sleep 1; echo agent3 start" },
    });
    assert.equal(out.activity.tool, "Bash");
    assert.equal(out.activity.verb, "running a command");
  });

  it("real shell work still reports on PreToolUse", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "ls tmp-claude-presence-live" },
    });
    assert.equal(out.activity.tool, "Bash");
    assert.equal(out.activity.verb, "running a command");
  });

  it("parent Stop clears activity + Task placeholders; keeps agent rows", () => {
    // Old clear:true wiped parallel agent rows → Discord recounted 1→2→3.
    // clearTasks drops "delegating…" so Discord can return to editing.
    const out = fromHook({ ...base, hook_event_name: "Stop" });
    assert.equal(out.activity, null);
    assert.deepEqual(out.operationPatch, { clearTasks: true });
  });

  it("clearTasks keeps agent rows and drops Task placeholders", () => {
    const ops = applyOperationPatch(
      {
        toolu_t: {
          id: "toolu_t",
          kind: "tool",
          tool: "Task",
          verb: "delegating to a subagent",
          target: null,
          since: 1,
        },
        agent_w: {
          id: "agent_w",
          kind: "agent",
          tool: "Write",
          verb: "writing",
          target: "a.ts",
          since: 2,
        },
      },
      { clearTasks: true },
    );
    assert.equal(ops.toolu_t, undefined);
    assert.equal(ops.agent_w.kind, "agent");
  });

  it("subagent Stop removes only that agent row", () => {
    const out = fromHook({
      ...base,
      hook_event_name: "Stop",
      agent_id: "agent_writer",
    });
    assert.deepEqual(out.operationPatch, { remove: "agent_writer" });
  });

  it("THE BUG: Interrupt clears a cancelled running command", () => {
    const out = fromHook({ ...base, hook_event_name: "Interrupt" });
    assert.equal(out.activity, null);
    assert.deepEqual(out.operationPatch, { clear: true });
  });

  it("starts a session with no activity", () => {
    const out = fromHook({ ...base, hook_event_name: "SessionStart", model: "Opus 5" });
    assert.equal(out.activity, null);
    assert.equal(typeof out.startedAt, "number");
  });

  it("carries the parent pid, which is how the extension reaps dead sessions", () => {
    const previous = process.env.CLAUDE_CODE_ENTRYPOINT;
    delete process.env.CLAUDE_CODE_ENTRYPOINT;
    try {
      const out = fromHook({ ...base, hook_event_name: "Stop" });
      assert.equal(out.pid, process.ppid);
      assert.equal(out.runtime, "cli");
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT;
      else process.env.CLAUDE_CODE_ENTRYPOINT = previous;
    }
  });

  it("persists runtime ide on panel hooks so the extension can reap by freshness", () => {
    const previous = process.env.CLAUDE_CODE_ENTRYPOINT;
    process.env.CLAUDE_CODE_ENTRYPOINT = "claude-vscode";
    try {
      const out = fromHook({ ...base, hook_event_name: "Stop" });
      assert.equal(out.pid, null);
      assert.equal(out.runtime, "ide");
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT;
      else process.env.CLAUDE_CODE_ENTRYPOINT = previous;
    }
  });
});

describe("IDE vs CLI identity", () => {
  it("recognizes the VS Code panel entrypoint", () => {
    assert.equal(isIdeEntrypoint("claude-vscode"), true);
    assert.equal(isIdeEntrypoint("cli"), false);
    assert.equal(isIdeEntrypoint(undefined), false);
  });

  it("keeps CLI hooks on process.ppid", () => {
    const out = resolveHookIdentity({
      cwd: "/w",
      entrypoint: "cli",
      ppid: 4242,
      locks: [{ pid: process.pid, workspaceFolders: ["/w"] }],
    });
    assert.deepEqual(out, { pid: 4242, cwd: "/w", runtime: "cli" });
  });

  it("never stamps an IDE lock or hook parent pid — freshness reaps the session", () => {
    const out = resolveHookIdentity({
      cwd: "/w/src",
      entrypoint: "claude-vscode",
      ppid: 9999,
      locks: [{ pid: process.pid, workspaceFolders: ["/w"] }],
    });
    assert.deepEqual(out, { pid: null, cwd: "/w/src", runtime: "ide" });
  });

  it("fills cwd from the IDE lock when the payload omits it and only one lock is alive", () => {
    const out = resolveHookIdentity({
      cwd: null,
      entrypoint: "claude-vscode",
      ppid: 9999,
      locks: [{ pid: process.pid, workspaceFolders: ["/w"] }],
    });
    assert.deepEqual(out, { pid: null, cwd: "/w", runtime: "ide" });
  });

  it("does not guess cwd across multiple IDE locks when payload cwd is missing", () => {
    const out = resolveHookIdentity({
      cwd: null,
      entrypoint: "claude-vscode",
      ppid: 9999,
      locks: [
        { pid: process.pid, workspaceFolders: ["/a"] },
        { pid: process.pid, workspaceFolders: ["/b"] },
      ],
    });
    assert.deepEqual(out, { pid: null, cwd: null, runtime: "ide" });
  });

  it("matchIdeLock prefers the workspace that contains cwd and never falls back", () => {
    const locks = [
      { pid: process.pid, workspaceFolders: ["/other"] },
      { pid: process.pid, workspaceFolders: ["/w"] },
    ];
    const matched = matchIdeLock(locks, "/w/src");
    assert.ok(matched);
    assert.deepEqual(matched.workspaceFolders, ["/w"]);
    assert.equal(matchIdeLock(locks, "/nope"), null);
  });

  it("pathBelongsTo compares on a segment boundary", () => {
    assert.equal(pathBelongsTo("/w/app/src", "/w/app"), true);
    assert.equal(pathBelongsTo("/w/app2", "/w/app"), false);
  });
});

describe("fromStatusLine", () => {
  it("redacts secret-shaped session_name", () => {
    const out = fromStatusLine({
      session_name: "sk-ant-api03-secretvaluehere1234567890",
      workspace: { current_dir: "/w" },
    });
    assert.equal(out.sessionTitle, null);
  });

  it("never writes a pid — its own parent is a shell that is about to exit", () => {
    // Stamping it here reaped the session between turns: hooks kept the real
    // pid while a tool ran, and the next status line replaced it with a corpse.
    const previous = process.env.CLAUDE_CODE_ENTRYPOINT;
    delete process.env.CLAUDE_CODE_ENTRYPOINT;
    try {
      const out = fromStatusLine({ session_name: "s", workspace: { current_dir: "/w" } });
      assert.equal("pid" in out, false);
      assert.equal(out.runtime, "cli");
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT;
      else process.env.CLAUDE_CODE_ENTRYPOINT = previous;
    }
  });
});

describe("targetOf", () => {
  const cases = [
    ["Edit", { file_path: "/w/src/build.ts" }, "build.ts"],
    ["Write", { file_path: "/w/.env" }, ".env"],
    ["Write", { file_path: "/w/api_key.txt" }, null],
    ["NotebookEdit", { notebook_path: "/w/a.ipynb" }, "a.ipynb"],
    ["Bash", { command: "npm run build -- --watch" }, "npm run"],
    ["Bash", { command: "git commit -m 'x'" }, "git commit"],
    ["Bash", { command: "ls" }, "ls"],
    ["Bash", { command: "/usr/local/bin/node script.mjs" }, "node"],
    ["Shell", { command: "npm run test" }, "npm run"],
    ["Grep", { pattern: "sk-live-abc", path: "/w/src" }, "src"],
    ["Glob", { pattern: "**/*.ts" }, null],
    ["Task", { subagent_type: "reviewer", prompt: "secret plan" }, "reviewer"],
    ["WebFetch", { url: "https://www.example.com/p?token=abc" }, "example.com"],
    ["WebSearch", { query: "how do I rotate my aws key" }, null],
    ["TodoWrite", { todos: [{ content: "ship it" }] }, null],
  ];

  for (const [tool, input, expected] of cases) {
    it(`${tool} ${JSON.stringify(input).slice(0, 44)} → ${expected}`, () => {
      assert.equal(targetOf(input, tool), expected);
    });
  }
});

/**
 * The load-bearing half. Everything below is a real shape of secret that has
 * appeared in somebody's command line or search, and none of it may reach a
 * chat server. A failure here is a disclosure, not a cosmetic bug.
 */
describe("targetOf never leaks user content", () => {
  const leaks = [
    ["Bash", { command: "curl -H 'Authorization: Bearer sk-live-abc' https://api.x" }, "curl"],
    // The binary survives; the assignment carrying the key does not.
    ["Bash", { command: "ANTHROPIC_API_KEY=sk-ant-123 claude -p 'hi'" }, "claude"],
    ["Bash", { command: "psql postgres://user:hunter2@db.internal/prod" }, "psql"],
    ["Bash", { command: "ssh deploy@10.0.0.4 'cat /etc/shadow'" }, "ssh"],
    ["Bash", { command: "echo $STRIPE_SECRET | base64" }, "echo"],
    ["Bash", { command: "npm token create" }, "npm"],
    ["Bash", { command: "gh secret set FOO" }, "gh"],
    // Sole credential-shaped token must not become the target.
    ["Bash", { command: "sk-live-abc123" }, null],
    ["Grep", { pattern: "AKIA[0-9A-Z]{16}", path: "/w/infra" }, "infra"],
    ["Grep", { pattern: "password" }, null],
    ["Task", { prompt: "the customer list is attached" }, null],
    ["WebFetch", { url: "https://api.example.com/v1/keys?token=sk-live-abc" }, "api.example.com"],
  ];

  for (const [tool, input, expected] of leaks) {
    it(`${tool}: ${Object.values(input)[0].toString().slice(0, 46)}`, () => {
      const target = targetOf(input, tool);
      assert.equal(target, expected);
      // Belt and braces: whatever came back, it isn't a fragment of the input.
      const secrets = ["sk-live-abc", "sk-ant-123", "hunter2", "AKIA", "shadow", "STRIPE", "customer"];
      for (const secret of secrets) {
        assert.ok(!(target ?? "").includes(secret), `leaked ${secret}`);
      }
    });
  }
});

describe("status line", () => {
  it("renders the thinking state without a dangling target", () => {
    const text = statusLineText({
      model: "Opus 5",
      activity: { tool: null, verb: "thinking", target: null },
      tokens: { input: 72015, output: 199, usedPercentage: 7 },
    });
    assert.equal(text, "Opus 5 — thinking — 72.2K tok — 7% ctx");
  });
});

/**
 * The status line runs a *copy* of this file, because `${CLAUDE_PLUGIN_ROOT}`
 * is undefined in that context. A copy that never refreshes is a fork, and a
 * silent one — it keeps exiting 0 long after the schema has moved past it.
 */
describe("token tier copy", () => {
  it("refreshes a copy the plugin has moved past", () => {
    assert.equal(shouldRefreshCopy("/plugin/bridge.mjs", "/home/bridge.mjs", "old", "new"), true);
  });

  it("leaves an up-to-date copy alone", () => {
    assert.equal(shouldRefreshCopy("/plugin/bridge.mjs", "/home/bridge.mjs", "same", "same"), false);
  });

  it("never writes a file onto itself", () => {
    // The copy runs in statusline mode from this same path; without the guard
    // it would rewrite itself while Claude Code is reading its output.
    assert.equal(shouldRefreshCopy("/home/bridge.mjs", "/home/bridge.mjs", "a", "b"), false);
  });
});

describe("sidecar merge lock", () => {
  it("THE BUG: sequential SubagentStart merges keep every agent row and clear the lock", () => {
    // Cross-process races need the lock; this asserts merge is usable under it
    // and does not leave a stale .lock that would stall later hooks.
    const sessionId = `lock-test-${Date.now()}-${process.pid}`;
    const file = pathFor(sessionId);
    assert.ok(file);
    try {
      for (const agent_id of ["agent_a", "agent_b", "agent_c"]) {
        merge(
          sessionId,
          fromHook({
            session_id: sessionId,
            cwd: "/w",
            hook_event_name: "SubagentStart",
            agent_id,
            agent_type: "worker",
          }),
        );
      }
      const data = JSON.parse(readFileSync(file, "utf8"));
      assert.deepEqual(Object.keys(data.operations).sort(), [
        "agent_a",
        "agent_b",
        "agent_c",
      ]);
      assert.equal(existsSync(`${file}.lock`), false);
    } finally {
      rmSync(file, { force: true });
      rmSync(`${file}.lock`, { force: true });
    }
  });
});
