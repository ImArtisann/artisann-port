import { TurnstileSiteKey } from "#domain/Challenge";

const siteKey = import.meta.env.PUBLIC_TURNSTILE_SITE_KEY?.trim() ?? "";

/**
 * The note composer's build settings. The Worker and the browser bundle are built with the same
 * environment, so both read the same values and the page state never carries them.
 */
export const NOTES_SETTINGS = {
    siteKey: TurnstileSiteKey.make(siteKey),
    composerEnabled: siteKey !== "" && import.meta.env.PUBLIC_NOTES_COMPOSER === "enabled",
};
