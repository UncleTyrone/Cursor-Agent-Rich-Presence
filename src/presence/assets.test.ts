import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";
import {
  assetForLanguage,
  currentAssetRef,
  languageIdFromFileName,
  refreshAssetRef,
  resetAssetRefForTests,
  seedAssetRef,
} from "./assets.js";

afterEach(() => {
  resetAssetRefForTests();
});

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

describe("asset CDN ref", () => {
  it("defaults to floating main until a commit is resolved", () => {
    assert.equal(currentAssetRef(), "main");
    assert.match(
      assetForLanguage("typescript").key,
      /raw\.githubusercontent\.com\/.+\/main\/assets\/typescript\.png$/,
    );
  });

  it("seeds from a cached SHA immediately", () => {
    const sha = "a".repeat(40);
    seedAssetRef(sha);
    assert.equal(currentAssetRef(), sha);
    assert.match(
      assetForLanguage("file").key,
      new RegExp(`raw\\.githubusercontent\\.com/.+/${sha}/assets/file\\.png$`),
    );
  });

  it("ignores a non-SHA cache value", () => {
    seedAssetRef("v0.2.4");
    assert.equal(currentAssetRef(), "main");
  });

  it("pins to the tip commit from GitHub", async () => {
    const sha = "b".repeat(40);
    const ref = await refreshAssetRef({
      fetchImpl: async () =>
        new Response(JSON.stringify({ object: { sha } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    assert.equal(ref, sha);
    assert.equal(currentAssetRef(), sha);
  });

  it("keeps the seeded SHA when GitHub fails", async () => {
    const sha = "c".repeat(40);
    seedAssetRef(sha);
    const ref = await refreshAssetRef({
      fetchImpl: async () => new Response("nope", { status: 403 }),
    });
    assert.equal(ref, sha);
    assert.equal(currentAssetRef(), sha);
  });

  it("keeps main when the response has no usable SHA", async () => {
    const ref = await refreshAssetRef({
      fetchImpl: async () =>
        new Response(JSON.stringify({ object: { sha: "short" } }), { status: 200 }),
    });
    assert.equal(ref, "main");
  });
});
