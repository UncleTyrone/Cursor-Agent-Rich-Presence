/**
 * Icon resolution. Discord accepts a raw https URL for `large_image`/`small_image`
 * and proxies it, so nothing is ever uploaded to the application — that is what
 * lets a custom `applicationId` work with zero setup. See SPEC.md §Assets.
 *
 * Icons are served from this fork via raw.githubusercontent.com (Discord's
 * image proxy is more reliable with that host than jsDelivr). At activate we
 * resolve `main`'s tip commit from GitHub and pin the URL to that SHA
 * (immutable, cacheable). Until that resolves — or if the lookup fails — we
 * fall back to `main`, then to the last SHA cached in globalState.
 */

const ASSET_REPO = "UncleTyrone/Cursor-Ultimate-Rich-Presence";
const ASSET_BRANCH = "main";
/** Floating branch ref used before / without a resolved commit SHA. */
const FLOATING_REF = ASSET_BRANCH;

let assetRef: string = FLOATING_REF;

export const ASSET_REF_STATE_KEY = "assets.commitRef";

export interface Asset {
  readonly key: string;
  readonly text: string;
}

/** languageId → icon basename. Unlisted languages fall back to a generic file. */
const ICONS: Readonly<Record<string, string>> = {
  typescript: "typescript",
  typescriptreact: "typescript",
  javascript: "javascript",
  javascriptreact: "javascript",
  python: "python",
  rust: "rust",
  go: "go",
  java: "java",
  kotlin: "kotlin",
  swift: "swift",
  c: "c",
  cpp: "cpp",
  csharp: "csharp",
  ruby: "ruby",
  php: "php",
  html: "html",
  css: "css",
  scss: "css",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  toml: "toml",
  markdown: "markdown",
  shellscript: "shell",
  sql: "sql",
  dockerfile: "docker",
  lua: "lua",
  dart: "dart",
  elixir: "elixir",
  haskell: "haskell",
  scala: "scala",
  vue: "vue",
  svelte: "svelte",
  plaintext: "file",
};

/** Human-readable label shown on icon hover. */
const NAMES: Readonly<Record<string, string>> = {
  // Anything whose capitalisation isn't just "first letter up" needs to be here
  // — `capitalise("typescript")` yields "Typescript", which looks like a typo.
  // Discord rejects small_text shorter than 2 characters — never use a lone "C".
  typescript: "TypeScript",
  javascript: "JavaScript",
  typescriptreact: "TypeScript React",
  javascriptreact: "JavaScript React",
  python: "Python",
  rust: "Rust",
  go: "Go",
  java: "Java",
  kotlin: "Kotlin",
  swift: "Swift",
  // Discord rejects 1-char small_text. Avoid "C++"/"C#"/"F#" — some clients
  // treat those as invalid and wipe the whole badge via our strip fallback.
  c: "C lang",
  cpp: "Cpp",
  csharp: "CSharp",
  ruby: "Ruby",
  php: "PHP",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  json: "JSON",
  yaml: "YAML",
  toml: "TOML",
  markdown: "Markdown",
  sql: "SQL",
  xml: "XML",
  latex: "LaTeX",
  dockerfile: "Dockerfile",
  makefile: "Makefile",
  objectivec: "Objective C",
  fsharp: "FSharp",
  restructuredtext: "reStructuredText",
  vue: "Vue",
  svelte: "Svelte",
  scala: "Scala",
  lua: "Lua",
  dart: "Dart",
  elixir: "Elixir",
  haskell: "Haskell",
  git: "Git",
  shellscript: "Shell",
  jsonc: "JSON with comments",
};

function assetBase(): string {
  // raw.githubusercontent.com is more reliable for Discord's image proxy than
  // jsDelivr (which sometimes left the large image as Discord's "?" placeholder).
  return `https://raw.githubusercontent.com/${ASSET_REPO}/${assetRef}/assets`;
}

function url(name: string): string {
  return `${assetBase()}/${name}.png`;
}

/** Current asset ref (`main` or a 40-char commit SHA). */
export function currentAssetRef(): string {
  return assetRef;
}

/**
 * Seed the CDN ref from a previously cached SHA so the first presence send
 * already uses an immutable URL while a fresh GitHub lookup runs.
 */
export function seedAssetRef(cached: string | undefined): void {
  if (cached && isCommitSha(cached)) assetRef = cached;
}

/**
 * Resolve `main`'s tip commit and pin assets to that SHA.
 * On failure, keeps the seeded/cached SHA or `main`.
 */
export async function refreshAssetRef(options?: {
  readonly fetchImpl?: typeof fetch;
}): Promise<string> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") return assetRef;

  try {
    const response = await fetchFn(
      `https://api.github.com/repos/${ASSET_REPO}/git/ref/heads/${ASSET_BRANCH}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "Cursor-Ultimate-Rich-Presence",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      },
    );
    if (!response.ok) return assetRef;

    const body = (await response.json()) as { object?: { sha?: string } };
    const sha = body.object?.sha;
    if (!isCommitSha(sha)) return assetRef;

    assetRef = sha;
    return assetRef;
  } catch {
    return assetRef;
  }
}

/** Test helper — reset module state between cases. */
export function resetAssetRefForTests(): void {
  assetRef = FLOATING_REF;
}

export function assetForLanguage(languageId: string | null): Asset {
  if (!languageId) return { key: url("file"), text: "Idle" };
  const icon = ICONS[languageId] ?? "file";
  const text = discordAssetLabel(NAMES[languageId] ?? capitalise(languageId));
  return { key: url(icon), text };
}

/**
 * Discord SET_ACTIVITY rejects `small_text` / `large_text` under 2 characters.
 * A lone "C" (from languageId `c`) used to blank the whole badge via our
 * strip-images fallback. Also strip `#`/`+` which have tripped the same path
 * for Cpp / CSharp labels.
 */
export function discordAssetLabel(label: string): string {
  const cleaned = label
    .replace(/\+/g, "p")
    .replace(/#/g, "Sharp")
    .replace(/—/g, "-")
    .trim();
  if (cleaned.length === 0) return "File";
  return cleaned.length === 1 ? `${cleaned} lang` : cleaned;
}

/**
 * The large image is the app, not the file: a card whose headline picture is a
 * 512px "MD" reads as a markdown document, not as Cursor. The language icon it
 * displaced moves to the badge slot — see build.ts.
 */
export function appAsset(): Asset {
  return { key: url("cursor"), text: "Cursor" };
}

/**
 * AI-session fallback badge when no language is known (shell-only, thinking,
 * etc.). When a file language is available, `build` prefers that icon instead
 * so Read/Write of `.ts` / `.py` / … show the language mark in the corner.
 */
export function badgeForKind(kind: "claudeCode" | "cursorAi" | "editing" | "idle"): Asset | null {
  switch (kind) {
    case "claudeCode":
      return { key: url("claude"), text: "Claude Code" };
    case "cursorAi":
      return { key: url("cursor-ai"), text: "Cursor AI" };
    case "editing":
    case "idle":
      return null;
  }
}

/** Common path extensions → VS Code `languageId` keys used by `ICONS`. */
const EXT_TO_LANGUAGE: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescriptreact",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascriptreact",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  json: "json",
  jsonc: "jsonc",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  md: "markdown",
  markdown: "markdown",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  ps1: "shellscript",
  sql: "sql",
  dockerfile: "dockerfile",
  lua: "lua",
  dart: "dart",
  ex: "elixir",
  exs: "elixir",
  hs: "haskell",
  scala: "scala",
  vue: "vue",
  svelte: "svelte",
};

/** Map a file name / path to a `languageId`, or null when unknown. */
export function languageIdFromFileName(fileName: string | null | undefined): string | null {
  if (!fileName) return null;
  const base = fileName.replace(/\\/g, "/").split("/").pop() ?? fileName;
  if (/^dockerfile$/i.test(base)) return "dockerfile";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  return EXT_TO_LANGUAGE[base.slice(dot + 1).toLowerCase()] ?? null;
}

function isCommitSha(value: string | undefined): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
}

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
