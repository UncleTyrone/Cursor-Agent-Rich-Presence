import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { focusOperation, operationPriority, partySize } from "./rotate.js";

describe("focusOperation", () => {
  it("returns null for empty", () => {
    assert.equal(focusOperation([], 0), null);
  });

  it("returns the only op", () => {
    const op = { id: "a", since: 1 };
    assert.equal(focusOperation([op], 0), op);
  });

  it("prefers a write over older and newer reads", () => {
    const readOld = {
      id: "r1",
      since: 1,
      category: "read" as const,
      tool: "Read",
    };
    const write = {
      id: "w1",
      since: 50,
      category: "write" as const,
      tool: "Write",
    };
    const readNew = {
      id: "r2",
      since: 100,
      category: "read" as const,
      tool: "Read",
    };
    assert.equal(focusOperation([readOld, write, readNew], 0)?.id, "w1");
    assert.equal(focusOperation([readOld, write, readNew], 60_000)?.id, "w1");
  });

  it("pins the freshest read instead of rotating through a stack", () => {
    const a = { id: "a", since: 1, category: "read" as const, tool: "Read" };
    const b = { id: "b", since: 2, category: "read" as const, tool: "Read" };
    const c = { id: "c", since: 3, category: "read" as const, tool: "Read" };
    assert.equal(focusOperation([a, b, c], 0, 5_000)?.id, "c");
    assert.equal(focusOperation([a, b, c], 5_000, 5_000)?.id, "c");
    assert.equal(focusOperation([a, b, c], 10_000, 5_000)?.id, "c");
  });

  it("rotates parallel writes that started together", () => {
    const a = { id: "a", since: 100, category: "write" as const, tool: "Write" };
    const b = { id: "b", since: 101, category: "write" as const, tool: "Write" };
    assert.equal(focusOperation([a, b], 0, 5_000)?.id, "b");
    assert.equal(focusOperation([a, b], 5_000, 5_000)?.id, "a");
  });

  it("prefers the newest write when they are far apart", () => {
    const a = { id: "a", since: 1, category: "write" as const, tool: "Write" };
    const b = { id: "b", since: 60_000, category: "write" as const, tool: "Write" };
    assert.equal(focusOperation([a, b], 0, 5_000)?.id, "b");
    assert.equal(focusOperation([a, b], 5_000, 5_000)?.id, "b");
  });

  it("Grep/Write/real Shell outpace sleep; sleep still shows when alone", () => {
    const sleep = {
      id: "sleep",
      since: 200,
      category: "shell" as const,
      tool: "Bash",
      verb: "running a command",
      target: "sleep",
    };
    const cursorSleep = {
      id: "cursor-sleep",
      since: 201,
      category: "shell" as const,
      tool: "Shell",
      verb: "running a command",
      target: "start-sleep",
    };
    const grep = {
      id: "grep",
      since: 100,
      category: "search" as const,
      tool: "Grep",
      verb: "searching",
      target: "tmp-claude-presence-live",
    };
    const npm = {
      id: "npm",
      since: 50,
      category: "shell" as const,
      tool: "Shell",
      verb: "running a command",
      target: "npm test",
    };
    assert.equal(operationPriority(sleep), 8);
    assert.equal(operationPriority(cursorSleep), 8);
    assert.ok(operationPriority(grep) > operationPriority(sleep));
    assert.ok(operationPriority(npm) > operationPriority(sleep));
    assert.equal(focusOperation([sleep, grep], 0, 5_000)?.id, "grep");
    assert.equal(focusOperation([cursorSleep, npm], 0, 5_000)?.id, "npm");
    assert.equal(focusOperation([sleep], 0, 5_000)?.id, "sleep");
  });

  it("THE BUG: never headlines pace sleep while a write is also live", () => {
    const sleepA = {
      id: "sleep-a",
      since: 100,
      category: "shell" as const,
      tool: "Bash",
      verb: "running a command",
      target: "sleep",
    };
    const sleepB = {
      id: "sleep-b",
      since: 101,
      category: "shell" as const,
      tool: "Shell",
      verb: "running a command",
      target: "Start-Sleep -Seconds 3",
    };
    const write = {
      id: "write",
      since: 102,
      category: "write" as const,
      tool: "Write",
      verb: "writing",
      target: "agent1-a.ts",
    };
    // Diversity must not rotate Write → sleep across ticks.
    assert.equal(focusOperation([sleepA, sleepB, write], 0, 5_000)?.id, "write");
    assert.equal(focusOperation([sleepA, sleepB, write], 5_000, 5_000)?.id, "write");
    assert.equal(focusOperation([sleepA, sleepB, write], 10_000, 5_000)?.id, "write");
  });

  it("rotates distinct real shells and never lands on concurrent sleep", () => {
    const sleep = {
      id: "sleep",
      since: 100,
      category: "shell" as const,
      tool: "Bash",
      verb: "running a command",
      target: "sleep",
    };
    const npm = {
      id: "npm",
      since: 100,
      category: "shell" as const,
      tool: "Shell",
      verb: "running a command",
      target: "npm test",
    };
    const yarn = {
      id: "yarn",
      since: 100,
      category: "shell" as const,
      tool: "Shell",
      verb: "running a command",
      target: "yarn test",
    };
    const ids = [0, 5_000, 10_000, 15_000].map(
      (t) => focusOperation([sleep, npm, yarn], t, 5_000)?.id,
    );
    assert.ok(ids.every((id) => id === "npm" || id === "yarn"));
    assert.ok(ids.includes("npm"));
    assert.ok(ids.includes("yarn"));
  });

  it("may repeat sleep when every live agent is sleeping", () => {
    const a = {
      id: "a",
      since: 100,
      tool: "Bash",
      verb: "running a command",
      target: "sleep",
    };
    const b = {
      id: "b",
      since: 101,
      tool: "Bash",
      verb: "running a command",
      target: "sleep",
    };
    const c = {
      id: "c",
      since: 102,
      tool: "Bash",
      verb: "running a command",
      target: "sleep",
    };
    assert.equal(focusOperation([a, b, c], 0, 5_000)?.target, "sleep");
    assert.equal(focusOperation([a, b, c], 5_000, 5_000)?.target, "sleep");
  });

  it("rotates distinct write targets instead of sticking on one file", () => {
    const a = {
      id: "a",
      since: 100,
      tool: "Write",
      verb: "writing",
      target: "a.ts",
      category: "write" as const,
    };
    const b = {
      id: "b",
      since: 101,
      tool: "Write",
      verb: "writing",
      target: "b.ts",
      category: "write" as const,
    };
    assert.equal(focusOperation([a, b], 0, 5_000)?.target, "b.ts");
    assert.equal(focusOperation([a, b], 5_000, 5_000)?.target, "a.ts");
    assert.equal(focusOperation([a, b], 10_000, 5_000)?.target, "b.ts");
  });
});

describe("operationPriority", () => {
  it("ranks write above read", () => {
    assert.ok(
      operationPriority({ id: "w", since: 0, category: "write", tool: "Write" }) >
        operationPriority({ id: "r", since: 0, category: "read", tool: "Read" }),
    );
  });
});

describe("partySize", () => {
  it("omits size for 0–1", () => {
    assert.equal(partySize(0), undefined);
    assert.equal(partySize(1), undefined);
  });

  it("encodes concurrency", () => {
    assert.deepEqual(partySize(3), [3, 3]);
  });
});
