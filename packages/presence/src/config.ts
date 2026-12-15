/**
 * Browser-safe presence configuration: constants and pure endpoint helpers. This module is
 * bundled into client code, so it never reads the environment and never
 * touches a credential.
 */

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const PORTFOLIO_API_ORIGIN = "https://presence.artisann.dev";

export const PRESENCE_WEBSOCKET_PATH = "/presence";

/** What follows the host of a bare origin: a root path and nothing else. */
const bareOriginParts = {
    pathname: Schema.Literal("/"),
    username: Schema.Literal(""),
    password: Schema.Literal(""),
    search: Schema.Literal(""),
    hash: Schema.Literal(""),
};

/** A bare origin over HTTPS, or over HTTP on an explicitly port-qualified loopback host. */
const isOriginLocation = Schema.is(
    Schema.Union([
        Schema.Struct({
            ...bareOriginParts,
            protocol: Schema.Literal("https:"),
            hostname: Schema.NonEmptyString,
        }),
        Schema.Struct({
            ...bareOriginParts,
            protocol: Schema.Literal("http:"),
            hostname: Schema.Literals(["localhost", "127.0.0.1"]),
            authority: Schema.String.check(
                Schema.isPattern(/^(?:localhost|127\.0\.0\.1):[0-9]+$/iu),
            ),
        }),
    ]),
);

/**
 * The authority exactly as written in `value`. URL normalizes the default :80 away, so local
 * HTTP is checked on this raw form, which must always name a port.
 */
function rawAuthority(value: string): string {
    return value.slice(value.indexOf("//") + 2).split("/")[0] ?? "";
}

/**
 * The base origin typed clients target. Production origins must use HTTPS; local
 * verification may use HTTP only for an explicitly-port-qualified loopback origin. The
 * value itself must already be trimmed and root-pathed.
 */
export const PortfolioApiOrigin = Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isTrimmed(),
    Schema.makeFilter<string>(
        (value) =>
            Option.exists(Option.liftThrowable(() => new URL(value))(), (url) =>
                isOriginLocation({
                    protocol: url.protocol,
                    hostname: url.hostname,
                    pathname: url.pathname,
                    username: url.username,
                    password: url.password,
                    search: url.search,
                    hash: url.hash,
                    authority: rawAuthority(value),
                }),
            ),
        { identifier: "Presence.PortfolioApiOrigin" },
    ),
).pipe(Schema.brand("Presence.PortfolioApiOrigin"));

export type PortfolioApiOrigin = typeof PortfolioApiOrigin.Type;

export const isPortfolioApiOrigin = Schema.is(PortfolioApiOrigin);

export const GITHUB_CRON = "*/15 * * * *";

/** The published site-content copy, written by the authoritative content writer. */
export const CONTENT_KEY = "site-content";

/** Custom domain bound to the presence Worker. */
export const PRESENCE_HOST = "presence.artisann.dev";

/**
 * Production KV namespace title. Other stages use separate namespaces so
 * test deployments cannot overwrite or delete the production last song.
 */
export const PRESENCE_KV_TITLE = "artisann-portfolio-presence";

/** The single key the snapshot lives under, written without any TTL. */
export const PRESENCE_SNAPSHOT_KEY = "snapshot";

/**
 * A snapshot older than this is reported as stale. The bot refreshes on every
 * confirmed Gateway presence change and periodic target confirmation, so 150s
 * tolerates a brief gap before the reader stops presenting the status as live.
 */
export const PRESENCE_STALE_AFTER_MS = 150_000;

/** Activity `type` Discord uses for "Listening to". */
export const DISCORD_LISTENING_ACTIVITY_TYPE = 2;

/** Activity `name` published by the YouTube Music rich-presence client. */
export const YOUTUBE_MUSIC_ACTIVITY_NAME = "YouTube Music";

/**
 * Hosts a song link may point at. A link is rendered in the portfolio, so an
 * unexpected host is rejected rather than proxied or trusted.
 */
export const SONG_URL_HOSTS: readonly string[] = [
    "music.youtube.com",
    "www.youtube.com",
    "youtube.com",
    "m.youtube.com",
    "youtu.be",
];

/**
 * Hosts an artwork URL may point at: the Google/YouTube image CDNs that back
 * YouTube Music thumbnails, plus Discord's own CDN and media proxy.
 */
export const ARTWORK_URL_HOSTS: readonly string[] = [
    "yt3.googleusercontent.com",
    "yt3.ggpht.com",
    "lh3.googleusercontent.com",
    "i.ytimg.com",
    "i9.ytimg.com",
    "cdn.discordapp.com",
    "media.discordapp.net",
];
