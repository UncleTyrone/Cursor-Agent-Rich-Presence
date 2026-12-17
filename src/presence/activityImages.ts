import type { Activity } from "./build.js";

/**
 * Drop external image fields so a rejected asset URL cannot blank the card.
 * Discord sometimes rejects SET_ACTIVITY when small/large image proxy fails;
 * retrying without images keeps the writing/thinking lines on the profile.
 */
export function stripActivityImages(activity: Activity): Activity {
  const {
    largeImageKey: _largeImageKey,
    largeImageText: _largeImageText,
    smallImageKey: _smallImageKey,
    smallImageText: _smallImageText,
    ...rest
  } = activity;
  return rest;
}

/**
 * Discord requires small_text / large_text length ≥ 2. Pad singles (e.g. "C")
 * so SET_ACTIVITY keeps the language badge instead of falling back to no images.
 */
export function padShortImageTexts(activity: Activity): Activity {
  const next: { -readonly [K in keyof Activity]?: Activity[K] } = { ...activity };
  let changed = false;
  if (typeof next.smallImageText === "string" && next.smallImageText.trim().length === 1) {
    next.smallImageText = `${next.smallImageText.trim()} `;
    changed = true;
  }
  if (typeof next.largeImageText === "string" && next.largeImageText.trim().length === 1) {
    next.largeImageText = `${next.largeImageText.trim()} `;
    changed = true;
  }
  return changed ? (next as Activity) : activity;
}
