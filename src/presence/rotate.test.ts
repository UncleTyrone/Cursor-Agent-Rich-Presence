import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { focusOperation, partySize } from "./rotate.js";

describe("focusOperation", () => {
  it("returns null for empty", () => {
    assert.equal(focusOperation([], 0), null);
  });

  it("returns the only op", () => {
    const op = { id: "a", since: 1 };
    assert.equal(focusOperation([op], 0), op);
  });

  it("rotates across the interval", () => {
    const a = { id: "a", since: 1 };
    const b = { id: "b", since: 2 };
    assert.equal(focusOperation([a, b], 0, 15_000)?.id, "a");
    assert.equal(focusOperation([a, b], 15_000, 15_000)?.id, "b");
    assert.equal(focusOperation([a, b], 30_000, 15_000)?.id, "a");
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
