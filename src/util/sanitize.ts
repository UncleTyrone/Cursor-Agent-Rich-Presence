/**
 * Safety sanitizer for presence fragments. Independent of privacy.mode —
 * even `full` must not broadcast credentials, env assignments, or raw prompts.
 */

const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SECRETISH =
  /(api[_-]?key|token|secret|password|passwd|authorization|bearer|sk-[a-z0-9]|AKIA[0-9A-Z])/i;

/** Strip leading KEY=value tokens from a command line before further parsing. */
export function stripEnvAssignments(command: string): string {
  const tokens = command.trim().split(/\s+/);
  while (tokens.length > 0 && ENV_ASSIGN.test(tokens[0]!)) tokens.shift();
  return tokens.join(" ");
}

/**
 * Safe shell fragment: binary (+ bare subcommand). Drops flags, paths, quotes,
 * assignments, and anything that looks credential-shaped.
 */
export function safeCommandFragment(command: string | null | undefined): string | null {
  if (!command) return null;
  const cleaned = stripEnvAssignments(command);
  if (!cleaned || SECRETISH.test(cleaned)) {
    const tokens = cleaned.trim().split(/\s+/);
    while (tokens.length > 0 && ENV_ASSIGN.test(tokens[0]!)) tokens.shift();
    const binary = basename(tokens[0] ?? "");
    if (!binary || !/^[a-z0-9._-]+$/i.test(binary)) return null;
    // Sole secret-shaped token (e.g. sk-live-…) must not become the target.
    if (SECRETISH.test(binary)) return null;
    return binary;
  }

  const tokens = cleaned.trim().split(/\s+/);
  const binary = basename(tokens[0] ?? "");
  if (!binary || !/^[a-z0-9._-]+$/i.test(binary)) return null;
  const second = tokens[1];
  if (second && /^[a-z][a-z0-9-]*$/i.test(second) && !SECRETISH.test(second)) {
    return `${binary} ${second}`;
  }
  return binary;
}

export function basename(value: string): string {
  return value.split(/[\\/]/).pop() || "";
}

/** Drop a string that looks like it embeds a secret. */
export function redactIfSecret(value: string | null | undefined): string | null {
  if (!value) return null;
  return SECRETISH.test(value) ? null : value;
}

/**
 * Humanize Agent file targets for Discord. Cursor often hands us dump paths
 * like `image-<uuid>.png` — showing that raw string is worse than the verb alone.
 */
export function displayFileTarget(value: string | null | undefined): string | null {
  if (!value) return null;
  if (SECRETISH.test(value)) return null;
  const name = basename(value);
  if (/^image-[0-9a-f]{8}-[0-9a-f-]+\.(png|jpe?g|gif|webp)$/i.test(name)) return "an image";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(name)) {
    return "a file";
  }
  if (/\.tmp$/i.test(name) || name.endsWith(".json.lock")) return null;
  return name || null;
}
