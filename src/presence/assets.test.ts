import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  appAsset,
  assetForLanguage,
  badgeForKind,
  languageIdFromFileName,
} from "./assets.js";

describe("languageIdFromFileName", () => {
  it("maps common extensions including TS/TSX", () => {
    assert.equal(languageIdFromFileName("a-write.ts"), "typescript");
    assert.equal(languageIdFromFileName("Foo.tsx"), "typescriptreact");
    assert.equal(languageIdFromFileName("path/to/app.py"), "python");
    assert.equal(languageIdFromFileName("styles.CSS"), "css");
    assert.equal(languageIdFromFileName("Dockerfile"), "dockerfile");
    assert.equal(languageIdFromFileName("Start-Sleep"), null);
    assert.equal(languageIdFromFileName("sample.kt"), "kotlin");
    assert.equal(languageIdFromFileName("sample.c"), "c");
  });
});

describe("discordAssetLabel / C language", () => {
  it("THE BUG: C / Cpp labels are Discord-safe (≥2 chars, no +/#)", () => {
    assert.equal(assetForLanguage("c").text, "C lang");
    assert.equal(assetForLanguage("cpp").text, "Cpp");
    assert.equal(assetForLanguage("csharp").text, "CSharp");
    assert.equal(assetForLanguage("kotlin").text, "Kotlin");
  });
});

describe("Discord portal art-asset keys", () => {
  it("returns portal keys, not CDN URLs", () => {
    assert.equal(assetForLanguage("typescript").key, "typescript");
    assert.equal(assetForLanguage("plaintext").key, "file");
    assert.equal(assetForLanguage(null).key, "file");
    assert.equal(appAsset().key, "cursor");
    assert.equal(badgeForKind("claudeCode")!.key, "claude");
    assert.equal(badgeForKind("cursorAi")!.key, "cursor-ai");
    assert.equal(badgeForKind("editing"), null);
  });
});
