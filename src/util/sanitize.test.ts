import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { redactIfSecret, safeCommandFragment, stripEnvAssignments } from "./sanitize.js";

describe("stripEnvAssignments", () => {
  it("drops leading KEY=value tokens", () => {
    assert.equal(stripEnvAssignments("FOO=1 BAR=2 npm test"), "npm test");
  });
});

describe("safeCommandFragment", () => {
  it("keeps binary and bare subcommand", () => {
    assert.equal(safeCommandFragment("npm run build -- --watch"), "npm run");
    assert.equal(safeCommandFragment("git commit -m 'x'"), "git commit");
  });

  it("does not leak bearer tokens", () => {
    assert.equal(safeCommandFragment("curl -H 'Authorization: Bearer sk-live-abc' https://x"), "curl");
  });

  it("collapses secret-shaped subcommands to the binary", () => {
    assert.equal(safeCommandFragment("npm token create"), "npm");
    assert.equal(safeCommandFragment("gh secret set FOO"), "gh");
  });

  it("nulls a command that is only a secret-shaped token", () => {
    assert.equal(safeCommandFragment("sk-live-abc123"), null);
  });

  it("returns null for empty", () => {
    assert.equal(safeCommandFragment(""), null);
    assert.equal(safeCommandFragment(null), null);
  });
});

describe("redactIfSecret", () => {
  it("nulls secret-shaped strings", () => {
    assert.equal(redactIfSecret("sk-live-abc"), null);
    assert.equal(redactIfSecret("client.ts"), "client.ts");
  });
});
