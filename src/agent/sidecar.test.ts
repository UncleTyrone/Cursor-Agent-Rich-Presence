import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { isAgentSidecarLive, type AgentSidecar } from "./sidecar.js";

function sidecar(overrides: Partial<AgentSidecar> = {}): AgentSidecar {
  return {
    version: 1,
    conversationId: "c1",
    pid: null,
    cwd: "/w",
    model: null,
    startedAt: 0,
    updatedAt: 1_000,
    operations: [],
    ...overrides,
  };
}

describe("isAgentSidecarLive", () => {
  it("treats recent null-pid sidecars as live", () => {
    assert.equal(isAgentSidecarLive(sidecar({ updatedAt: 1_000 }), 2_000), true);
  });

  it("reaps null-pid sidecars after the stale window", () => {
    const hour = 60 * 60 * 1000;
    assert.equal(isAgentSidecarLive(sidecar({ updatedAt: 1_000 }), 1_000 + hour), false);
  });

  it("requires both a live pid and a fresh updatedAt", () => {
    const livePid = process.pid;
    assert.equal(
      isAgentSidecarLive(sidecar({ pid: livePid, updatedAt: 1_000 }), 2_000),
      true,
    );
    const hour = 60 * 60 * 1000;
    assert.equal(
      isAgentSidecarLive(sidecar({ pid: livePid, updatedAt: 1_000 }), 1_000 + hour),
      false,
    );
  });
});
