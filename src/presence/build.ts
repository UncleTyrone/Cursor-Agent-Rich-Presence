import type { Config } from "../config.js";
import type { Snapshot } from "../state.js";
import { appAsset, assetForLanguage, badgeForKind, languageIdFromFileName } from "./assets.js";
import {
  clampField,
  claudeConcurrentOps,
  compact,
  format,
  resolveVariables,
  visibleOperations,
} from "./format.js";
import { focusOperation, partySize } from "./rotate.js";
import { select } from "./select.js";

export interface Activity {
  readonly type: 0;
  readonly details?: string;
  readonly state?: string;
  readonly startTimestamp?: number;
  readonly largeImageKey?: string;
  readonly largeImageText?: string;
  readonly smallImageKey?: string;
  readonly smallImageText?: string;
  readonly buttons?: ReadonlyArray<{ label: string; url: string }>;
  readonly party?: { size: [number, number] };
}

/** Snapshot → Discord payload. Pure; `null` means "clear the presence". */
export function build(
  snapshot: Snapshot,
  config: Config,
  now: number = Date.now(),
): Activity | null {
  if (!config.enabled) return null;

  const kind = select(snapshot, config);
  if (kind === "idle" && config.idleBehavior === "clearPresence") return null;

  const template = config.templates[kind];
  const details = clampField(format(template.details, snapshot, config, now));

  let state = clampField(format(template.state, snapshot, config, now));
  // The Claude Code line leads with session title / tokens / agent count. Without
  // those the template may still resolve via `{workspace}` — but older templates
  // used `{cursorUptime}` alone. Ask the snapshot for Claude-specific detail, and
  // borrow the editing line when there is nothing session-shaped left to say.
  if (kind === "claudeCode" && !hasClaudeDetail(snapshot, config)) {
    state = clampField(format(config.templates.editing.state, snapshot, config, now));
  }

  // Everything empty means the templates resolved to nothing — send no payload
  // rather than an empty card.
  if (!details && !state) return null;

  const languageId = resolveBadgeLanguage(snapshot, config, kind, now);
  const large = appAsset();
  // Language mark wins when known (Agent/Claude Read/Write of .ts etc.). AI
  // badges are the fallback when there is no file language. No AI and no
  // language → omit rather than stack two Cursor marks.
  const small =
    (languageId ? assetForLanguage(languageId) : null) ?? badgeForKind(kind);

  const activity: Mutable<Activity> = { type: 0 };
  if (details) activity.details = details;
  if (state) activity.state = state;

  if (config.showElapsedTime) {
    activity.startTimestamp = startFor(snapshot, config, kind, now);
  }

  activity.largeImageKey = large.key;
  activity.largeImageText = large.text;

  const hover = kind === "claudeCode"
    ? claudeHoverText(snapshot, config)
    : kind === "cursorAi"
      ? agentHoverText(snapshot, config)
      : null;
  if (hover) {
    // Discord rejects 1-char large_text the same way as details/state.
    activity.largeImageText = clampField(hover) ?? hover;
  }
  if (small) {
    activity.smallImageKey = small.key;
    // The visible lines belong to Claude during a session, so the badge hover
    // is where what *you* have open goes. Overflow, not headline.
    // Discord rejects small_text shorter than 2 chars (e.g. language "C") and
    // our fallback then stripped ALL images — no badge. Pad via clampField.
    const rawSmall = badgeHoverText(snapshot, config, kind) ?? small.text;
    activity.smallImageText = clampField(rawSmall) ?? `${rawSmall} `;
  }

  const buttons = resolveButtons(snapshot, config);
  if (buttons.length > 0) activity.buttons = buttons;

  if (kind === "cursorAi") {
    const live = snapshot.cursorAgentLive;
    const n = live
      ? Math.max(live.partyCount, visibleOperations(snapshot, config).length)
      : visibleOperations(snapshot, config).length;
    const size = partySize(n);
    if (size) activity.party = { size };
  } else if (kind === "claudeCode") {
    const live = snapshot.claudeLive;
    const n = live
      ? Math.max(live.partyCount, claudeConcurrentOps(live).length)
      : claudeConcurrentOps(live).length;
    const size = partySize(n);
    if (size) activity.party = { size };
  }

  return activity;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Is there anything on line 2 that came from the session, rather than from the
 * machine? Uptime alone is not worth a line.
 *
 * Parallel Task agents often have no sessionTitle and no token snapshot — only
 * `{claudeOpsSummary}` ("3 agents"). Treating that as "nothing Claude-specific"
 * used to swap the whole state line for the editing template (`{workspace} —
 * {branch}`), so Discord rotated Write/Bash/Read targets but line 2 stayed
 * "Cursor2Discord — main". Any busy concurrent row keeps the Claude state
 * template so the count (and party) stay visible.
 */
function hasClaudeDetail(snapshot: Snapshot, config: Config): boolean {
  const live = snapshot.claudeLive;
  if (!live) return false;
  // Busy ops are Claude-specific even with a blank title/token strip.
  if (claudeConcurrentOps(live).length > 0) return true;
  if (live.sessionTitle && config.privacy.mode !== "hideWorkspace" && config.privacy.mode !== "minimal") {
    return true;
  }
  return live.tokens !== null && config.claudeCode.showTokens && config.activity.tokens;
}

/**
 * Language badge from the focused Agent/Claude *file* target only.
 * Shell / sleep / thinking must not inherit the open editor's language (that
 * made Start-Sleep show TypeScript). No file target → null → AI badge.
 * Editing/idle still use the editor language.
 */
function resolveBadgeLanguage(
  snapshot: Snapshot,
  config: Config,
  kind: ReturnType<typeof select>,
  now: number,
): string | null {
  if (config.privacy.mode === "minimal") return null;

  if (kind === "cursorAi") {
    const focused = focusOperation(visibleOperations(snapshot, config), now);
    if (focused) {
      // Focused Shell/sleep/grep-without-path → AI badge, ignore editor .ts.
      return languageIdFromFileName(focused.target ?? null);
    }
    // Heuristic / no visible ops — editor language is the only signal.
    const fromEditor = snapshot.editor?.languageId ?? null;
    if (fromEditor && fromEditor !== "plaintext") return fromEditor;
    return languageIdFromFileName(snapshot.editor?.fileName ?? null);
  }

  if (kind === "claudeCode") {
    const live = snapshot.claudeLive;
    const focused = focusOperation(
      claudeConcurrentOps(live).map((op) => ({
        id: op.sessionId,
        since: op.since,
        tool: op.tool,
        verb: op.verb,
        target: op.target,
      })),
      now,
    );
    const rawTarget = focused?.target ?? live?.activity?.target ?? null;
    // Any focused/primary activity: file → language, Bash sleep → AI badge.
    if (focused || live?.activity) {
      return languageIdFromFileName(rawTarget);
    }
    return null;
  }

  const fromEditor = snapshot.editor?.languageId ?? null;
  if (fromEditor && fromEditor !== "plaintext") return fromEditor;
  return languageIdFromFileName(snapshot.editor?.fileName ?? null);
}

/**
 * `Cursor - build.ts`: the file the user has open, which Claude lines have
 * pushed off the card. Agent already shows the tool target on line 1 — use the
 * language label there (safe for Discord). Em dash / "C++" in small_text has
 * blanked the badge via SET_ACTIVITY rejection + strip-images.
 */
function badgeHoverText(
  snapshot: Snapshot,
  config: Config,
  kind: ReturnType<typeof select>,
): string | null {
  if (kind !== "claudeCode") return null;
  // Respects the same privacy rules as the visible lines, via `{file}`.
  const file = format("{file}", snapshot, config);
  return file ? `Cursor - ${file}` : null;
}

/** `Opus — 15.5K in / 1.2K out — 8% ctx`, or null when there's nothing to say. */
function claudeHoverText(snapshot: Snapshot, config: Config): string | null {
  const live = snapshot.claudeLive;
  if (!live) return null;

  const parts: string[] = [];
  if (live.model && config.activity.model) parts.push(live.model);
  const n = Math.max(live.partyCount, claudeConcurrentOps(live).length);
  if (n > 1) parts.push(`${n} agents`);
  if (live.tokens && config.claudeCode.showTokens && config.activity.tokens) {
    parts.push(`${compact(live.tokens.input)} in / ${compact(live.tokens.output)} out`);
    parts.push(`${live.tokens.usedPercentage}% ctx`);
  }
  return parts.length > 0 ? parts.join(" — ") : null;
}

function agentHoverText(snapshot: Snapshot, config: Config): string | null {
  if (!config.activity.model) return null;
  const live = snapshot.cursorAgentLive;
  if (!live) {
    // Heuristic fallback has no sidecar model — still label the hover.
    return snapshot.cursorAi.active && !snapshot.cursorHooksInstalled
      ? `Model: ${formatModelLabel(null)}`
      : null;
  }
  // Party size already lives on line 2 — hover is model only (never "hooks").
  return `Model: ${formatModelLabel(live.model)}`;
}

/** `default` → `Default`; `grok-4.7-high` → `Grok 4.7 High`. */
function formatModelLabel(model: string | null | undefined): string {
  const raw = (model ?? "default").trim() || "default";
  if (/^default$/i.test(raw)) return "Default";
  return raw
    .replace(/[_-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) =>
      /^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}

/**
 * Discord elapsed timer.
 *
 * Claude / Cursor Agent always use Cursor window open (`sessionStartedAt`) —
 * never sidecar startedAt (leftovers / Task spawns reset the clock).
 * Editing may use `fileOpenedAt` when `elapsedTimeResetsOnFileChange` is on
 * (default off so agents/Bugbot opening files do not zero the timer).
 */
function startFor(
  snapshot: Snapshot,
  config: Config,
  kind: ReturnType<typeof select>,
  _now: number,
): number {
  if (kind === "claudeCode" || kind === "cursorAi") {
    return snapshot.sessionStartedAt;
  }
  return config.elapsedTimeResetsOnFileChange
    ? snapshot.fileOpenedAt
    : snapshot.sessionStartedAt;
}

function resolveButtons(
  snapshot: Snapshot,
  config: Config,
): Array<{ label: string; url: string }> {
  const values = resolveVariables(snapshot, config);

  return config.buttons.flatMap((button) => {
    // `{repoUrl}` is the only variable buttons support; a workspace with no
    // remote drops the button entirely rather than linking somewhere broken.
    const url = button.url.replace(/\{repoUrl\}/g, values.repoUrl ?? " ");
    if (url.includes(" ")) return [];
    if (!/^https?:\/\//.test(url)) return [];
    const label = button.label.trim();
    if (!label) return [];
    return [{ label, url }];
  });
}
