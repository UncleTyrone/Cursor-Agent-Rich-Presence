import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { belongsTo, pickLongestContainingRoot } from "./paths.js";

describe("belongsTo", () => {
  it("matches the folder itself", () => {
    assert.equal(belongsTo("/work/app", "/work/app"), true);
  });

  it("matches a subdirectory", () => {
    assert.equal(belongsTo("/work/app/src/deep", "/work/app"), true);
  });

  it("does not match a sibling with a shared prefix", () => {
    // The bug this guards: a naive startsWith puts /work/app2's session on
    // /work/app's presence.
    assert.equal(belongsTo("/work/app2", "/work/app"), false);
  });

  it("normalises traversal and trailing separators", () => {
    assert.equal(belongsTo("/work/app/src/..", "/work/app/"), true);
    assert.equal(belongsTo("/work/app/../other", "/work/app"), false);
  });

  it("is false for a missing cwd", () => {
    assert.equal(belongsTo(null, "/work/app"), false);
    assert.equal(belongsTo(undefined, "/work/app"), false);
  });

  it("matches case-insensitively on Windows", { skip: process.platform !== "win32" }, () => {
    assert.equal(belongsTo("D:\\Work\\App\\src", "d:\\work\\app"), true);
    assert.equal(belongsTo("D:\\Work\\App2", "d:\\work\\app"), false);
  });

  it("matches Cursor's /D:/cwd shape on Windows", { skip: process.platform !== "win32" }, () => {
    // Without this, path.resolve turns /D:/foo into D:\D:\foo and Agent
    // presence never matches the workspace — Discord sticks on editing.
    assert.equal(belongsTo("/D:/Projects/Cursor2Discord", "D:\\Projects\\Cursor2Discord"), true);
    assert.equal(belongsTo("/D:/Projects/Cursor2Discord/src", "D:\\Projects\\Cursor2Discord"), true);
    assert.equal(belongsTo("/D:/Projects/Other", "D:\\Projects\\Cursor2Discord"), false);
  });
});

describe("pickLongestContainingRoot", () => {
  it("THE BUG: sibling with a shared prefix is not inside the shorter root", () => {
    assert.equal(
      pickLongestContainingRoot("/work/app2/src/main.ts", ["/work/app", "/work/app2"]),
      "/work/app2",
    );
    assert.equal(pickLongestContainingRoot("/work/app2/src/main.ts", ["/work/app"]), undefined);
    assert.equal(pickLongestContainingRoot("/work/project/a.ts", ["/work/proj"]), undefined);
  });

  it("picks the longest containing root for nested repos", () => {
    assert.equal(
      pickLongestContainingRoot("/work/mono/pkg/src/a.ts", ["/work/mono", "/work/mono/pkg"]),
      "/work/mono/pkg",
    );
  });
});
