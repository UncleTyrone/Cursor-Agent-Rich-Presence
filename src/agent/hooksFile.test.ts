import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, after } from "node:test";
import { parseHooksJson, readHooksFile } from "./hooksFile.js";

const dir = mkdtempSync(join(tmpdir(), "c2d-hooks-"));

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("parseHooksJson", () => {
  it("accepts an object", () => {
    const doc = parseHooksJson('{"version":1,"hooks":{}}');
    assert.equal(doc.version, 1);
  });

  it("rejects arrays and primitives", () => {
    assert.throws(() => parseHooksJson("[]"));
    assert.throws(() => parseHooksJson("null"));
    assert.throws(() => parseHooksJson('"x"'));
  });

  it("rejects corrupt JSON", () => {
    assert.throws(() => parseHooksJson("{not json"));
  });
});

describe("readHooksFile", () => {
  it("returns null when the file is missing", () => {
    assert.equal(readHooksFile(join(dir, "missing.json")), null);
  });

  it("loads a valid document", () => {
    const path = join(dir, "ok.json");
    writeFileSync(path, '{"version":1,"hooks":{"stop":[{"command":"x"}]}}\n');
    const doc = readHooksFile(path);
    assert.equal(doc?.hooks?.stop?.[0]?.command, "x");
  });

  it("throws on corrupt contents instead of returning null", () => {
    const path = join(dir, "corrupt.json");
    writeFileSync(path, "{broken");
    assert.throws(() => readHooksFile(path));
  });
});
