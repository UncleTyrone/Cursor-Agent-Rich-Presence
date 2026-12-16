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
