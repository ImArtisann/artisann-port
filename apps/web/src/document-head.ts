import { DEFAULT_ASSETS_HOST } from "@artisann-port/assets/config";
import { assetDimensions, assetUrl, requireAssetPath } from "@artisann-port/assets/urls";

/** The build's settings for `index.html`'s head. */
export interface DocumentHeadSettings {
    /** Traks' public site key; empty leaves Traks out. */
    readonly traksSiteKey: string;
    /** `PUBLIC_ASSETS_HOST`, a host or an origin; empty means the default assets host. */
    readonly assetsHost: string;
}

const escapeCharacter = (character: string) => {
    switch (character) {
        case "&":
            return "&amp;";
        case "<":
            return "&lt;";
        case ">":
            return "&gt;";
        case '"':
            return "&quot;";
        default:
            return "&#39;";
    }
};

const escape = (value: string) => value.replace(/[&<>"']/gu, escapeCharacter);

const SOCIAL_ASSET = requireAssetPath("opengraph/site.png");

/**
 * Fills `index.html`'s build-time parts: the social image on the configured assets host, Traks'
 * queue stub and script when the build has a site key. The other tags are static so crawlers
 * can read them and Turnstile can find its script.
 */
export const fillDocumentHead = (html: string, settings: DocumentHeadSettings): string => {
    const host = settings.assetsHost
        .trim()
        .replace(/^https?:\/\//iu, "")
        .replace(/\/+$/, "");

    const socialImage = assetUrl(SOCIAL_ASSET, new URL(`https://${host || DEFAULT_ASSETS_HOST}`));

    const { width, height } = assetDimensions(SOCIAL_ASSET);

    const traks =
        settings.traksSiteKey === ""
            ? ""
            : [
                  "<script>window.traks=window.traks||function(){(window.traks.q=window.traks.q||[]).push(arguments)}</script>",
                  `<script defer data-site="${escape(settings.traksSiteKey)}" src="https://analytics-collect.artisann.dev/t.js"></script>`,
              ].join("\n");

    return html
        .replaceAll("__SOCIAL_IMAGE__", escape(socialImage))
        .replaceAll("__SOCIAL_IMAGE_WIDTH__", String(width))
        .replaceAll("__SOCIAL_IMAGE_HEIGHT__", String(height))
        .replace("<!--traks-->", () => traks);
};
