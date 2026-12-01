import { DEFAULT_ASSETS_HOST } from "@artisann-port/assets/config";
import { assetDimensions, assetHost, assetUrl, requireAssetPath } from "@artisann-port/assets/urls";
import type { SiteContent } from "@artisann-port/portfolio-domain/content";
import { HtmlServer } from "@effect/ui/html";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { styles as noteStyles } from "./app/notes.ts";
import { CANONICAL_URL, Portfolio, TITLE } from "./app/portfolio.ts";
import type { PortfolioProps } from "./app/portfolio-state.ts";
import { classifyDocumentRequest } from "./document-request.ts";
import { NOTES_SETTINGS } from "./lib/notes-settings.ts";
import { loadSiteContent } from "./lib/site-content.ts";

export interface PortfolioFetcher {
    fetch(request: Request): Promise<Response>;
}
export interface PortfolioEnvironment {
    readonly PORTFOLIO: PortfolioFetcher;
}

/** The built client entry and the files the document links before it runs. */
export interface ClientAssets {
    readonly entryScript: string;
    readonly stylesheets: ReadonlyArray<string>;
    readonly modulePreloads: ReadonlyArray<string>;
    /** Module scripts at the end of `<head>`: the Vite client in dev. */
    readonly headScripts: ReadonlyArray<string>;
}

/** The build's settings for the document; the Worker reads them from `import.meta.env`. */
export interface DocumentSettings {
    /** Traks' public site key; empty leaves Traks out. */
    readonly traksSiteKey: string;
    /** `PUBLIC_ASSETS_HOST`, a host or an origin; empty means the default assets host. */
    readonly assetsHost: string;
}

export const isPortfolioRequest = (request: Request): boolean => {
    const path = new URL(request.url).pathname;
    return (
        path === "/api" ||
        path.startsWith("/api/") ||
        path === "/presence" ||
        /^\/projects\/[^/]+\/og-image$/u.test(path)
    );
};

const DESCRIPTION =
    "Artisann — a developer and automation architect in Dallas. Projects, open source, and a little about me.";
const IMAGE_ALT =
    "Artisann — developer and automation architect in Dallas, with two pixel-art cats on a dark background.";
const escape = (value: string) =>
    value.replace(/[&<>"']/gu, (character) => {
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
    });
const socialAsset = requireAssetPath("opengraph/site.png");
const dimensions = assetDimensions(socialAsset);
/**
 * The head the shell owns, right after the app's title as before. The Turnstile script must stay
 * a static tag, and the theme script applies the stored theme before the first paint.
 */
const headStart = (assetsHost: string) => {
    const socialImage = assetUrl(
        socialAsset,
        `https://${assetHost(assetsHost) || DEFAULT_ASSETS_HOST}`,
    );
    return `
<link rel="canonical" href="${escape(CANONICAL_URL)}">
<meta property="og:url" content="${escape(CANONICAL_URL)}">
<meta name="description" content="${escape(DESCRIPTION)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Artisann">
<meta property="og:title" content="${escape(TITLE)}">
<meta property="og:description" content="${escape(DESCRIPTION)}">
<meta property="og:image" content="${escape(socialImage)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${dimensions.width}">
<meta property="og:image:height" content="${dimensions.height}">
<meta property="og:image:alt" content="${escape(IMAGE_ALT)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escape(TITLE)}">
<meta name="twitter:description" content="${escape(DESCRIPTION)}">
<meta name="twitter:image" content="${escape(socialImage)}">
<meta name="twitter:image:alt" content="${escape(IMAGE_ALT)}">
<meta name="theme-color" content="#111214">
<link rel="icon" href="/favicon.ico" sizes="any">
<script defer src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"></script>`;
};
const HEAD_END = `
<script>try{const dark=localStorage.getItem("theme")!=="light";document.documentElement.classList.toggle("dark",dark);document.querySelector('meta[name="theme-color"]')?.setAttribute("content",dark?"#111214":"#F5F6F7")}catch{}</script>
<style>${noteStyles}</style>`;

/** Traks' queue stub and script, only when the build has a site key. */
const traksScripts = (siteKey: string) =>
    siteKey === ""
        ? []
        : [
              "<script>window.traks=window.traks||function(){(window.traks.q=window.traks.q||[]).push(arguments)}</script>",
              `<script defer data-site="${escape(siteKey)}" src="https://analytics-collect.artisann.dev/t.js"></script>`,
          ];

/**
 * The page around the app. `class="dark"` belongs to the shell: the theme script and the
 * `ApplyTheme` Command change it, and the app's head never sets a class on `<html>`. The app
 * renders straight into `<body>`; the state and entry scripts follow its markers.
 */
export const renderDocument = (
    rendered: HtmlServer.Rendered<unknown>,
    assets: ClientAssets,
    settings: DocumentSettings,
) =>
    [
        "<!doctype html>",
        `<html class="dark" ${rendered.htmlAttributes}>`,
        `<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${rendered.head}`,
        headStart(settings.assetsHost),
        ...traksScripts(settings.traksSiteKey),
        HEAD_END,
        ...assets.modulePreloads.map(
            (href) => `<link rel="modulepreload" crossorigin href="${escape(href)}">`,
        ),
        ...assets.stylesheets.map(
            (href) => `<link rel="stylesheet" crossorigin href="${escape(href)}">`,
        ),
        ...assets.headScripts.map((src) => `<script type="module" src="${escape(src)}"></script>`),
        `</head><body${rendered.bodyAttributes === "" ? "" : ` ${rendered.bodyAttributes}`}>${rendered.html}`,
        `<script type="application/json" id="state">${HtmlServer.serializeState(rendered.state)}</script>`,
        `<script type="module" crossorigin src="${escape(assets.entryScript)}"></script>`,
        "</body></html>",
    ].join("\n");

let initialContent: Promise<SiteContent> | undefined;

/**
 * The page as the Worker renders it. It waits for nothing, so the photos, GitHub, weather and
 * presence show their loading state and the browser fetches them. The props ride along in the
 * state for the browser's `HtmlHydrate.decodeProps`.
 */
export const renderPortfolio = (props: PortfolioProps) =>
    HtmlServer.renderToHtml(Portfolio, props, {
        budget: 0,
        static: true,
        includeProps: true,
    }).pipe(Effect.provide(FetchHttpClient.layer));

/** The home page, with the content loaded once per isolate. */
const renderHome = (assets: ClientAssets, settings: DocumentSettings) =>
    Effect.gen(function* () {
        const content = yield* Effect.promise(() => (initialContent ??= loadSiteContent()));
        const now = yield* DateTime.now;
        const rendered = yield* renderPortfolio({
            initialContent: content,
            initialYear: DateTime.getPartUtc(now, "year"),
            ...NOTES_SETTINGS,
        });
        if (rendered.model === undefined || rendered.failures.length > 0) {
            yield* Effect.logError("The portfolio page failed to render", {
                failures: rendered.failures.length,
            });
            return new Response("Internal server error", { status: 500 });
        }
        return new Response(renderDocument(rendered, assets, settings), {
            headers: { "content-type": "text/html; charset=utf-8" },
        });
    });

/**
 * The Worker's request path: the backend's paths go to `PORTFOLIO`, `/` renders the page, and
 * every other path gets a 404. The build prerenders `/` through it, so the static asset serves
 * the same document.
 */
export const handlePortfolioRequest = async (
    request: Request,
    env: PortfolioEnvironment,
    assets: ClientAssets,
    settings: DocumentSettings,
): Promise<Response> => {
    if (isPortfolioRequest(request)) return env.PORTFOLIO.fetch(request);
    const url = new URL(request.url);
    const readable = request.method === "GET" || request.method === "HEAD";
    const document = readable ? classifyDocumentRequest(request, url) : undefined;
    if (document?.page === false)
        return new Response(null, {
            status: 404,
            headers: new Headers(document.vary === undefined ? {} : { vary: document.vary }),
        });
    const response =
        url.pathname !== "/"
            ? new Response("Not found", { status: 404 })
            : !readable
              ? new Response("Method not allowed", {
                    status: 405,
                    headers: { allow: "GET, HEAD" },
                })
              : await Effect.runPromise(renderHome(assets, settings));
    if (document?.vary !== undefined) response.headers.set("vary", document.vary);
    return request.method === "HEAD"
        ? new Response(null, { status: response.status, headers: response.headers })
        : response;
};
