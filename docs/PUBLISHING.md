# Publishing & Discord App ID (guide — run when ready)

Do these **after** `npm run test:all` is green and you have pushed the fork.

## 1. Discord Application ID

1. Open https://discord.com/developers/applications
2. New Application → name it **Cursor Ultimate Rich Presence** (or **Cursor**)
3. Copy the **Application ID** (not the bot token)
4. Set it in `src/constants.ts` as `DEFAULT_APPLICATION_ID`, or leave blank in
   settings and set `cursorUltimateRichPresence.applicationId` for testing
5. Rich Presence assets are **not** required — this project uses https image URLs

## 2. Open VSX / Cursor store

1. Create a publisher on https://open-vsx.org matching `UncleTyrone`
2. Create a personal access token; store as `OVSX_PAT` (never commit it)
3. `npm run package` → produces `ultimate-rich-presence-0.2.1.vsix`
4. `npx ovsx publish ultimate-rich-presence-0.2.1.vsix -p %OVSX_PAT%`
   (For Microsoft Marketplace: upload that VSIX in the publisher portal. The
   package `name` must not contain platform tokens like `discord` / `cursor`
   or the upload is auto-rejected as “suspicious content”.)
5. Cursor’s extension panel reads Open VSX — search **Cursor Ultimate Rich Presence**

## 3. Claude Code marketplace (optional)

Update marketplace / plugin install docs to `UncleTyrone/Cursor-Ultimate-Rich-Presence` once the
GitHub fork exists and the plugin path is published.
