/**
 * Icon resolution. Keys are Rich Presence Art Assets uploaded on the Discord
 * Developer Portal for this application (see Assets → Rich Presence Assets).
 * Discord accepts those names as `large_image` / `small_image` — no CDN, no
 * GitHub fetch, no commit pinning. See SPEC.md §Assets.
 */

export interface Asset {
  readonly key: string;
  readonly text: string;
}

/** languageId → Discord art-asset key. Unlisted languages fall back to `file`. */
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

export function assetForLanguage(languageId: string | null): Asset {
  if (!languageId) return { key: "file", text: "Idle" };
  const icon = ICONS[languageId] ?? "file";
  const text = discordAssetLabel(NAMES[languageId] ?? capitalise(languageId));
  return { key: icon, text };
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
  return { key: "cursor", text: "Cursor" };
}

/**
 * AI-session fallback badge when no language is known (shell-only, thinking,
 * etc.). When a file language is available, `build` prefers that icon instead
 * so Read/Write of `.ts` / `.py` / … show the language mark in the corner.
 */
export function badgeForKind(kind: "claudeCode" | "cursorAi" | "editing" | "idle"): Asset | null {
  switch (kind) {
    case "claudeCode":
      return { key: "claude", text: "Claude Code" };
    case "cursorAi":
      return { key: "cursor-ai", text: "Cursor AI" };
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

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
