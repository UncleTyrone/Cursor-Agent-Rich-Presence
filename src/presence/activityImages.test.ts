import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Activity } from "./build.js";
import { stripActivityImages } from "./activityImages.js";

const clientSrc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "client.ts"),
  "utf8",
);

describe("stripActivityImages", () => {
  it("THE BUG: keeps writing line when Discord rejects asset URLs", () => {
    const activity: Activity = {
      type: 0,
      details: "Cursor Agent — writing sample.js",
      state: "1 agent — Cursor2Discord — main",
      largeImageKey: "https://example/cursor.png",
      largeImageText: "Model: Default",
      smallImageKey: "https://example/javascript.png",
      smallImageText: "JavaScript",
    };
    const stripped = stripActivityImages(activity);
    assert.equal(stripped.details, "Cursor Agent — writing sample.js");
    assert.equal(stripped.state, "1 agent — Cursor2Discord — main");
    assert.equal("smallImageKey" in stripped, false);
    assert.equal("largeImageKey" in stripped, false);
  });
});

describe("THE BUG: setActivity rejection must not wipe presence", () => {
  it("send() catch keeps the connection — does not call handleDrop", () => {
    // Prior bug: catch { this.handleDrop(...) } disconnected Discord on a bad
    // small_image URL mid-Write, leaving the profile with no Playing card.
    const sendMethod = clientSrc.slice(
      clientSrc.indexOf("private async send("),
      clientSrc.indexOf("private async setActivityOrFallback("),
    );
    const catchBlock = sendMethod.slice(sendMethod.indexOf("} catch (error)"));
    assert.match(catchBlock, /keeping connection/);
    assert.doesNotMatch(
      catchBlock,
      /this\.handleDrop\(/,
      "setActivity/clearActivity failures must not tear down the IPC socket",
    );
  });

  it("retries without images after a rejected asset URL", () => {
    assert.match(clientSrc, /setActivityOrFallback/);
    assert.match(clientSrc, /retrying without images/);
    assert.match(clientSrc, /stripActivityImages/);
  });
});
