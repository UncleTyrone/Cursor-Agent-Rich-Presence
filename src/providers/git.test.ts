import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { pickRepoRootForFile } from "./git.js";

describe("pickRepoRootForFile", () => {
  it("THE BUG: sibling with a shared prefix is not inside the shorter root", () => {
    assert.equal(
      pickRepoRootForFile("/work/app2/src/main.ts", ["/work/app", "/work/app2"]),
      "/work/app2",
    );
    assert.equal(pickRepoRootForFile("/work/app2/src/main.ts", ["/work/app"]), undefined);
    assert.equal(pickRepoRootForFile("/work/project/a.ts", ["/work/proj"]), undefined);
  });

  it("picks the longest containing root for nested repos", () => {
    assert.equal(
      pickRepoRootForFile("/work/mono/pkg/src/a.ts", ["/work/mono", "/work/mono/pkg"]),
      "/work/mono/pkg",
    );
  });

  it("is case-insensitive on Windows-style paths", () => {
    assert.equal(
      pickRepoRootForFile("D:\\Work\\App\\src\\a.ts", ["d:\\work\\app"]),
      "d:\\work\\app",
    );
  });
});
