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
  // The Claude Code line leads with the session title and tokens, both of which
  // need the token tier. Without it the template still resolves — `{cursorUptime}`
  // always does — so an emptiness check isn't enough to notice there is nothing
  // Claude-specific left to say. Ask the snapshot instead, and borrow the editing
  // line rather than shipping `up 3h 12m` as a whole line of its own.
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
    const size = partySize(visibleOperations(snapshot, config).length);
    if (size) activity.party = { size };
  } else if (kind === "claudeCode") {
    const size = partySize(claudeConcurrentOps(snapshot.claudeLive).length);
    if (size) activity.party = { size };
  }

  return activity;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Is there anything on line 2 that came from the session, rather than from the
 * machine? Uptime alone is not worth a line.
 */
function hasClaudeDetail(snapshot: Snapshot, config: Config): boolean {
  const live = snapshot.claudeLive;
  if (!live) return false;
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
  const n = claudeConcurrentOps(live).length;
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
  const n = visibleOperations(snapshot, config).length;
  if (n > 1) parts.push(`${n} agents`);
  parts.push(live.source === "hooks" ? "hooks" : "heuristic");
  return parts.join(" — ");
}

function startFor(
  snapshot: Snapshot,
  config: Config,
  kind: ReturnType<typeof select>,
  now: number,
): number {
  // The sidecar knows when the session actually began; the terminal watcher
  // only knows when it noticed. Parallel agents: timer follows the focused op.
  if (kind === "claudeCode" && snapshot.claudeLive) {
    const concurrent = claudeConcurrentOps(snapshot.claudeLive);
    if (concurrent.length > 1) {
      const focused = focusOperation(
        concurrent.map((op) => ({
          id: op.sessionId,
          since: op.since,
          tool: op.tool,
        })),
        now,
      );
      if (focused?.since) return focused.since;
    }
    return snapshot.claudeLive.startedAt;
  }
  if (kind === "claudeCode" && snapshot.claudeCode.since) return snapshot.claudeCode.since;
  if (kind === "cursorAi") {
    // Prefer the focused tool's start — conversation startedAt is hours old.
    const focused = focusOperation(visibleOperations(snapshot, config), now);
    if (focused?.since) return focused.since;
    if (snapshot.cursorAgentLive?.startedAt) return snapshot.cursorAgentLive.startedAt;
    if (snapshot.cursorAi.since) return snapshot.cursorAi.since;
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
