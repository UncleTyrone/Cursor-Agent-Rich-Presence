import type { Config } from "../config.js";
import type { Snapshot } from "../state.js";
import { appAsset, assetForLanguage, badgeForKind } from "./assets.js";
import {
  clampField,
  claudeConcurrentOps,
  compact,
  format,
  resolveVariables,
  visibleOperations,
} from "./format.js";
import { partySize } from "./rotate.js";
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

  const languageId =
    config.privacy.mode === "minimal" ? null : (snapshot.editor?.languageId ?? null);
  const large = appAsset();
  // No AI running and no language to show means the badge would only repeat the
  // large image — omit it rather than stack two Cursor marks on one card.
  const small = badgeForKind(kind) ?? (languageId ? assetForLanguage(languageId) : null);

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
  if (hover) activity.largeImageText = hover;
  if (small) {
    activity.smallImageKey = small.key;
    // The visible lines belong to Claude during a session, so the badge hover
    // is where what *you* have open goes. Overflow, not headline.
    activity.smallImageText = badgeHoverText(snapshot, config, kind) ?? small.text;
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
 * `Cursor — build.ts`: the file the user has open, which the Claude lines have
 * pushed off the card. Null outside a Claude session, where the badge's own
 * label is already right and the file is on line 1 anyway.
 */
function badgeHoverText(
  snapshot: Snapshot,
  config: Config,
  kind: ReturnType<typeof select>,
): string | null {
  if (kind !== "claudeCode" && kind !== "cursorAi") return null;
  // Respects the same privacy rules as the visible lines, via `{file}`.
  const file = format("{file}", snapshot, config);
  return file ? `Cursor — ${file}` : null;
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
  const live = snapshot.cursorAgentLive;
  if (!live) {
    // Heuristic fallback has no sidecar — still mark the source honestly.
    return snapshot.cursorAi.active && !snapshot.cursorHooksInstalled ? "heuristic" : null;
  }
  const parts: string[] = [];
  if (live.model && config.activity.model) parts.push(live.model);
  const n = Math.max(live.partyCount, visibleOperations(snapshot, config).length);
  if (n > 1) parts.push(`${n} agents`);
  parts.push(live.source === "hooks" ? "hooks" : "heuristic");
  return parts.join(" — ");
}

/**
 * Discord elapsed timer for Claude / Cursor Agent.
 *
 * Prefer the sidecar's first-prompt `startedAt`, but never earlier than this
 * Cursor window (`sessionStartedAt` = extension activate ≈ reboot). Leftover
 * disk sidecars from a prior Cursor run keep ancient startedAt while still
 * updating — that made Discord show "1h online" right after a 2-minute boot,
 * and jumping from editing (boot clock) → agents (stale startedAt) broke the
 * timeline the moment any agent ran.
 */
export function presenceStartedAt(
  sidecarStartedAt: number | null | undefined,
  sessionStartedAt: number,
): number {
  if (sidecarStartedAt == null || !Number.isFinite(sidecarStartedAt)) {
    return sessionStartedAt;
  }
  return Math.max(sidecarStartedAt, sessionStartedAt);
}

function startFor(
  snapshot: Snapshot,
  config: Config,
  kind: ReturnType<typeof select>,
  _now: number,
): number {
  // Keep the timer stable under parallel focus rotation — do not follow
  // focusOperation.since (jumps every 5s and churns the Discord hash).
  if (kind === "claudeCode" && snapshot.claudeLive) {
    return presenceStartedAt(snapshot.claudeLive.startedAt, snapshot.sessionStartedAt);
  }
  if (kind === "claudeCode" && snapshot.claudeCode.since) {
    return presenceStartedAt(snapshot.claudeCode.since, snapshot.sessionStartedAt);
  }
  if (kind === "cursorAi") {
    if (snapshot.cursorAgentLive?.startedAt) {
      return presenceStartedAt(
        snapshot.cursorAgentLive.startedAt,
        snapshot.sessionStartedAt,
      );
    }
    if (snapshot.cursorAi.since) {
      return presenceStartedAt(snapshot.cursorAi.since, snapshot.sessionStartedAt);
    }
  }
  return config.elapsedTimeResetsOnFileChange ? snapshot.fileOpenedAt : snapshot.sessionStartedAt;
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
