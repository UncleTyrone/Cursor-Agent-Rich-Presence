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
