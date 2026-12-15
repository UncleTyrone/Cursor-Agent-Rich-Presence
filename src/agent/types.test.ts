import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { categoryForTool } from "./types.js";

describe("categoryForTool", () => {
  it("treats beforeMCPExecution as mcp even for bare tool names", () => {
    assert.equal(categoryForTool("browser_navigate", "beforeMCPExecution"), "mcp");
    assert.equal(categoryForTool("MCP:browser_navigate", "preToolUse"), "mcp");
  });

  it("maps TabRead/TabWrite to tab, matching the installed bridge", () => {
    assert.equal(categoryForTool("TabRead"), "tab");
    assert.equal(categoryForTool("TabWrite"), "tab");
  });

  it("maps StrReplace to write", () => {
    assert.equal(categoryForTool("StrReplace"), "write");
  });
});
