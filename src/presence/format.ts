import type { Config } from "../config.js";
import { isTaskPlaceholder, type AgentOperation } from "../agent/types.js";
import type { Snapshot } from "../state.js";
import { displayFileTarget } from "../util/sanitize.js";
import { focusOperation } from "./rotate.js";

/**
 * Template expansion.
 *
 * The one non-obvious rule: an unresolvable variable collapses the separator
 * around it, so `"{workspace} — {branch}"` with no git repo yields
 * `"my-project"` rather than `"my-project — "`. See SPEC.md §Payload construction.
 */

const VARIABLE = /\{(\w+)\}/g;

export function visibleOperations(
  snapshot: Snapshot,
  config: Config,
): readonly AgentOperation[] {
  const live = snapshot.cursorAgentLive;
  if (!live) return [];
  const filtered = live.operations.filter((op) => {
    if (op.category === "thinking" && !config.activity.thinking) return false;
    // Task spawn rows are not real work — they pin "delegating…" forever.
    if (isTaskPlaceholder(op)) return false;
    return config.activity[op.category] !== false;
  });
  // Tab / empty → nothing for Agent presence (fall through to editing).
  return filtered.filter((op) => op.category !== "tab");
}

export function resolveVariables(
  snapshot: Snapshot,
  config: Config,
  now: number = Date.now(),
): Readonly<Record<string, string | null>> {
  const { editor, workspace, git, claudeLive } = snapshot;
  const mode = config.privacy.mode;

  const hideFiles =
    mode === "hideFileNames" || mode === "minimal" || config.activity.file === false;
  const hideWorkspace =
    mode === "hideWorkspace" || mode === "minimal" || config.activity.workspace === false;
  const hideGit = hideWorkspace || config.activity.git === false;

  const activity = claudeLive?.activity ?? null;
  const target = activity?.target ?? null;
  // The target is a file name Claude is touching, so it answers to the same
  // rules as the file the user has open.
  const hideTarget = hideFiles || (target !== null && matchesIgnored(target, config));
  const showTokens = config.claudeCode.showTokens && config.activity.tokens;
  const tokens = showTokens ? (claudeLive?.tokens ?? null) : null;

  const ops = visibleOperations(snapshot, config);
  const focused = focusOperation(ops, now);
  const agentTarget = displayFileTarget(focused?.target ?? null);
  const hideAgentTarget =
    hideFiles || (agentTarget !== null && matchesIgnored(agentTarget, config));

  const agentActivity = focused
    ? hideAgentTarget || !agentTarget
      ? focused.verb
      : `${focused.verb} ${agentTarget}`
    : snapshot.cursorAgentLive?.source === "heuristic" ||
        (snapshot.cursorAi.active && !snapshot.cursorHooksInstalled)
      ? "working"
      : null;

  const opsSummary =
    ops.length > 1 ? `${ops.length} ops` : ops.length === 1 ? "1 op" : null;

  return {
    tool: activity?.tool ?? null,
    verb: activity?.verb ?? null,
    target: hideTarget ? null : target,
    // Composed here rather than in a template so the "no separator left
    // dangling" case is one string, not three variables to reconcile.
    claudeActivity: activity
      ? hideTarget || !target
        ? activity.verb
        : `${activity.verb} ${target}`
      : null,
    // AI-generated from the user's prompt, so it reveals at least as much as a
    // file name does.
    sessionTitle: hideWorkspace ? null : (claudeLive?.sessionTitle ?? null),
    model:
      config.activity.model === false
        ? null
        : (claudeLive?.model ?? snapshot.cursorAgentLive?.model ?? null),
    tokensIn: tokens ? String(tokens.input) : null,
    tokensOut: tokens ? String(tokens.output) : null,
    contextPercent: tokens ? String(tokens.usedPercentage) : null,
    // Composed here for the same reason as `claudeActivity`: three variables
    // separated by punctuation would each need their own collapse rule.
    tokenSummary: tokens
      ? `${compact(tokens.input)} in / ${compact(tokens.output)} out — ${tokens.usedPercentage}% ctx`
      : null,
    // Discord renders one counting timer, which the Claude session owns. Both
    // durations are still wanted on the card, so they are also plain text.
    // `sessionStartedAt` is extension activation, which is `onStartupFinished`
    // — within a second or two of Cursor launching.
    cursorUptime: duration(now - snapshot.sessionStartedAt),
    claudeUptime: claudeLive ? duration(now - claudeLive.startedAt) : null,
    agentActivity,
    agentTool: focused?.tool ?? null,
    agentVerb: focused?.verb ?? null,
    agentTarget: hideAgentTarget ? null : agentTarget,
    agentOpsSummary: opsSummary,
    agentModel:
      config.activity.model === false ? null : (snapshot.cursorAgentLive?.model ?? null),
    file: hideFiles ? null : (editor?.fileName ?? null),
    ext: hideFiles ? null : (extensionOf(editor?.fileName) ?? null),
    relPath: hideFiles || hideWorkspace ? null : (editor?.relPath ?? null),
    language: editor?.languageId ?? null,
    workspace: hideWorkspace ? null : (workspace?.name ?? null),
    repo: hideGit ? null : (git?.repoName ?? null),
    branch: hideGit ? null : (git?.branch ?? null),
    repoUrl: hideGit ? null : (git?.remoteUrl ?? null),
    line: editor ? String(editor.line) : null,
    column: editor ? String(editor.column) : null,
    lineCount: editor ? String(editor.lineCount) : null,
    problems: editor ? String(editor.problems) : null,
  };
}

interface Token {
  readonly text: string;
  readonly isVariable: boolean;
  readonly resolved: boolean;
}

function tokenize(template: string, values: Readonly<Record<string, string | null>>): Token[] {
  const tokens: Token[] = [];
  let cursor = 0;

  for (const match of template.matchAll(new RegExp(VARIABLE))) {
    const index = match.index;
    if (index > cursor) {
      tokens.push({ text: template.slice(cursor, index), isVariable: false, resolved: true });
    }
    const value = values[match[1]!] ?? null;
    tokens.push({ text: value ?? "", isVariable: true, resolved: value !== null });
    cursor = index + match[0].length;
  }

  if (cursor < template.length) {
    tokens.push({ text: template.slice(cursor), isVariable: false, resolved: true });
  }

  return tokens;
}

/**
 * `72.0K`, `199`. Shared with the icon hover so one token count never renders
 * two different ways on the same card.
 */
export function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

/** `3h 12m`, `12m`. Never seconds — the card refreshes at most every few seconds. */
function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

export function format(
  template: string,
  snapshot: Snapshot,
  config: Config,
  now: number = Date.now(),
): string {
  const tokens = tokenize(template, resolveVariables(snapshot, config, now));
  const kept = tokens.map((token) => (token.resolved ? token.text : ""));

  // A variable that resolved to nothing leaves its joining punctuation dangling.
  // Drop the separator on one side of the hole — preferring the one before it,
  // so "{workspace} — {branch}" degrades to "my-project", not "my-project —".
  tokens.forEach((token, i) => {
    if (token.resolved) return;
    const before = tokens[i - 1];
    const after = tokens[i + 1];
    if (before && !before.isVariable && isSeparator(before.text)) kept[i - 1] = "";
    else if (after && !after.isVariable && isSeparator(after.text)) kept[i + 1] = "";
  });

  return collapse(kept.join(""));
}

/** A literal run that only exists to join two values. */
function isSeparator(text: string): boolean {
  return /^[\s\-—–|·:,/([\])]*$/.test(text);
}

/**
 * Neighbour removal handles a hole *between* two values, but not one at either
 * end — `"Claude Code — {claudeActivity}"` with no activity would otherwise
 * render as `"Claude Code —"`. Strip joining punctuation off both ends.
 */
function collapse(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^[\s\-—–|·:,/]+/, "")
    .replace(/[\s\-—–|·:,/]+$/, "")
    .trim();
}

function matchesIgnored(fileName: string, config: Config): boolean {
  // Patterns are globs over paths; a bare file name only ever matches the
  // basename portion, which is all the plugin gives us.
  return config.privacy.ignoredFiles.some((pattern) => {
    const base = pattern.split("/").pop() ?? pattern;
    const regexp = new RegExp(
      `^${base.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`,
      "i",
    );
    return regexp.test(fileName);
  });
}

function extensionOf(fileName: string | undefined): string | null {
  if (!fileName) return null;
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(dot + 1) : null;
}

const MAX_BYTES = 128;
const encoder = new TextEncoder();

/**
 * Discord truncates `details`/`state` at 128 **bytes** and rejects 1-char
 * strings. Clamp on a grapheme boundary, pad singles, and treat empty as
 * "omit the field" rather than sending "".
 */
export function clampField(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;

  let out = trimmed;
  if (encoder.encode(out).length > MAX_BYTES) {
    const graphemes = [...out];
    out = "";
    for (const grapheme of graphemes) {
      if (encoder.encode(out + grapheme + "…").length > MAX_BYTES) break;
      out += grapheme;
    }
    out += "…";
  }

  return out.length === 1 ? `${out} ` : out;
}
