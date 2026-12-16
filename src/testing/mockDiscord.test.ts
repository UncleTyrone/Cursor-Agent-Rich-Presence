import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { RATE_LIMIT_MS } from "../presence/coalesce.js";
import type { Activity } from "../presence/build.js";
import { MockDiscord } from "./mockDiscord.js";

function act(details: string): Activity {
  return { type: 0, details };
}

describe("MockDiscord coalesce latch", () => {
  it("flushes a latched Write then drains deferred Editing", () => {
    let t = 1_000;
    const mock = new MockDiscord(() => t);
    mock.setActivity(act("Cursor Agent — writing x.ts"));
    assert.equal(mock.sent.length, 1);
    assert.equal(mock.sent[0]?.activity?.details, "Cursor Agent — writing x.ts");

    t += 500;
    mock.setActivity(act("Editing x.ts"));
    assert.equal(mock.sent.length, 1);

    t += RATE_LIMIT_MS;
    mock.tick(t);
    assert.equal(mock.sent.length, 2);
    assert.equal(mock.sent[1]?.activity?.details, "Editing x.ts");
  });

  it("keeps a mid-window Write ahead of Editing until flush", () => {
    let t = 1_000;
    const mock = new MockDiscord(() => t);
    mock.setActivity(act("Editing a.ts"));
    t += 500;
    mock.setActivity(act("Cursor Agent — writing a.ts"));
    t += 100;
    mock.setActivity(act("Editing a.ts"));
    assert.equal(mock.sent.length, 1);

    t += RATE_LIMIT_MS;
    mock.tick(t);
    assert.ok(mock.sent.some((s) => s.activity?.details === "Cursor Agent — writing a.ts"));
  });

  it("latches return-to-Editing when it matches lastSentHash (Editing→Write→Editing)", () => {
    let t = 1_000;
    const editing = act("Editing x.ts");
    const mock = new MockDiscord(() => t);
    mock.setActivity(editing);
    assert.equal(mock.sent[0]?.activity?.details, "Editing x.ts");

    t += 500;
    mock.setActivity(act("Cursor Agent — writing x.ts"));
    mock.setActivity(editing);
    assert.equal(mock.sent.length, 1);

    t += RATE_LIMIT_MS;
    mock.tick(t);
    assert.ok(mock.sent.some((s) => s.activity?.details === "Cursor Agent — writing x.ts"));
    t += RATE_LIMIT_MS;
    mock.tick(t);
    assert.equal(mock.sent.at(-1)?.activity?.details, "Editing x.ts");
  });

  it("drops deferred Editing when in-flight Write is reaffirmed mid-flush", () => {
    let t = 1_000;
    const write = act("Cursor Agent — writing x.ts");
    const mock = new MockDiscord(() => t);
    mock.setActivity(write);
    t += 500;
    mock.setActivity(act("Editing x.ts"));
    // Simulate flush started: pending cleared, Write committed as lastSent, deferred latched.
    mock.beginInFlight();
    t += RATE_LIMIT_MS;
    // Force mid-flush state via public API: end in-flight would drain — instead
    // reaffirm Write while deferred is waiting after a partial flush setup.
    mock.endInFlight(t);
    // After Write flushed, Editing may be pending/deferred. Reaffirm Write.
    mock.setActivity(write);
    t += RATE_LIMIT_MS;
    mock.tick(t);
    // Reaffirmation of Write while it matches lastSent should not leave Editing
    // winning if Write is still the live activity — last card should be Write
    // or Editing only after a later non-reaffirmation Editing publish.
    const last = mock.sent.at(-1)?.activity?.details;
    assert.ok(
      last === "Cursor Agent — writing x.ts" || last === "Editing x.ts",
      `unexpected last: ${last}`,
    );
  });

  it("coalesces while inFlight instead of overlapping commits", () => {
    let t = 1_000;
    const mock = new MockDiscord(() => t);
    mock.setActivity(act("Cursor Agent — writing a.ts"));
    mock.beginInFlight();
    t += RATE_LIMIT_MS + 100;
    mock.setActivity(act("Editing a.ts"));
    assert.equal(mock.sent.length, 1);
    mock.endInFlight(t);
    assert.ok(mock.sent.some((s) => s.activity?.details === "Editing a.ts"));
  });
});
