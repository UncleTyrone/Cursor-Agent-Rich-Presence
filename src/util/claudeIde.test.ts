import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import {
  IDE_STALE_MS,
  isClaudeSidecarLive,
  isProcessAlive,
  sidecarBelongsToWorkspace,
  type IdeLock,
} from "./claudeIde.js";

const CLI_STALE_MS = 6 * 60 * 60 * 1000;
const folder = "/work/app";
const now = 1_000_000;

function lock(pid: number, folders: string[] = [folder]): IdeLock {
  return { pid, workspaceFolders: folders };
}

describe("isClaudeSidecarLive", () => {
  it("keeps explicit CLI sessions alive while the process lives", () => {
    assert.equal(
      isClaudeSidecarLive(
        { pid: process.pid, updatedAt: now - CLI_STALE_MS - 1, cwd: folder, runtime: "cli" },
        now,
        CLI_STALE_MS,
        [],
        folder,
      ),
      true,
    );
  });

  it("keeps legacy pid-only sidecars alive when the pid is not an IDE lock", () => {
    assert.equal(
      isClaudeSidecarLive(
        { pid: process.pid, updatedAt: now - CLI_STALE_MS - 1, cwd: folder },
        now,
        CLI_STALE_MS,
        [],
        folder,
      ),
      true,
    );
  });

  it("THE BUG: keeps a CLI session whose hook ppid died but statusline is fresh", () => {
    // Live failure: terminal Claude still running; Discord showed Editing because
    // isClaudeSidecarLive required process.ppid alive and statusline never rewrites pid.
    assert.equal(
      isClaudeSidecarLive(
        { pid: 2_147_483_646, updatedAt: now - 1_000, cwd: folder, runtime: "cli" },
        now,
        CLI_STALE_MS,
        [],
        folder,
      ),
      true,
    );
  });

  it("reaps a dead CLI pid once writes go stale", () => {
    assert.equal(
      isClaudeSidecarLive(
        {
          pid: 2_147_483_646,
          updatedAt: now - IDE_STALE_MS - 1,
          cwd: folder,
          runtime: "cli",
        },
        now,
        CLI_STALE_MS,
        [],
        folder,
      ),
      false,
    );
  });

  it("reaps IDE sessions by freshness", () => {
    assert.equal(
      isClaudeSidecarLive(
        { pid: null, updatedAt: now - 1_000, cwd: folder, runtime: "ide" },
        now,
        CLI_STALE_MS,
        [],
        folder,
      ),
      true,
    );
    assert.equal(
      isClaudeSidecarLive(
        { pid: null, updatedAt: now - IDE_STALE_MS - 1, cwd: folder, runtime: "ide" },
        now,
        CLI_STALE_MS,
        [],
        folder,
      ),
      false,
    );
  });

  it("freshness-gates legacy sidecars whose pid is the current IDE lock", () => {
    assert.equal(
      isClaudeSidecarLive(
        { pid: process.pid, updatedAt: now - IDE_STALE_MS - 1, cwd: folder },
        now,
        CLI_STALE_MS,
        [lock(process.pid)],
        folder,
      ),
      false,
    );
  });
});

describe("sidecarBelongsToWorkspace", () => {
  it("matches on cwd when present", () => {
    assert.equal(sidecarBelongsToWorkspace(`${folder}/src`, folder, []), true);
    assert.equal(sidecarBelongsToWorkspace("/other", folder, []), false);
  });

  it("adopts nothing when no workspace folder is open", () => {
    assert.equal(sidecarBelongsToWorkspace(`${folder}/src`, undefined, []), false);
    assert.equal(sidecarBelongsToWorkspace(null, undefined, []), false);
  });

  it("never guesses from IDE locks when cwd is null", () => {
    assert.equal(sidecarBelongsToWorkspace(null, folder, [lock(process.pid)]), false);
  });
});

describe("isProcessAlive", () => {
  it("detects this process", () => {
    assert.equal(isProcessAlive(process.pid), true);
  });
});
