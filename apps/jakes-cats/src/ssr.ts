import { Router } from "@effect/ui";
import { HtmlServer } from "@effect/ui/html";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { App } from "./App.ts";
import type { Page } from "./app-state.ts";
import { SITE_MARK_URL } from "./contracts.ts";
import { classifyDocumentRequest } from "./document-request.ts";
import { loadPage, pageFailure } from "./page.ts";
import { CatsRoute, resolveCatsUrl, routerUrl } from "./routes.ts";

export interface CatsBinding {
    readonly fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export interface CatsWorkerEnv {
    readonly CATS: CatsBinding;
}

/** The built client entry and the files the document links before it runs. */
export interface ClientAssets {
    readonly entryScript: string;
    readonly stylesheets: ReadonlyArray<string>;
    readonly modulePreloads: ReadonlyArray<string>;
    /** Module scripts at the end of `<head>`: the Vite client in dev. */
    readonly headScripts: ReadonlyArray<string>;
}

const DESCRIPTION = "Swipe through Jake's cat photos, heart the good ones, and leave a note.";

const escapeAttribute = (value: string) =>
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

/**
 * The page around the app. The app renders straight into `<body>`, so `#cats-app` stays the
 * body's first child; the state and entry scripts follow its markers.
 */
export const renderDocument = (rendered: HtmlServer.Rendered<unknown>, assets: ClientAssets) =>
    [
        "<!doctype html>",
        `<html ${rendered.htmlAttributes}>`,
        '<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
        rendered.head,
        `<meta name="description" content="${escapeAttribute(DESCRIPTION)}">`,
        '<meta name="theme-color" content="#faf3ea" media="(prefers-color-scheme: light)">',
        '<meta name="theme-color" content="#171310" media="(prefers-color-scheme: dark)">',
        '<meta property="og:title" content="Jake\'s Cats">',
        `<meta property="og:description" content="${escapeAttribute(DESCRIPTION)}">`,
        '<meta property="og:type" content="website">',
        '<meta name="twitter:card" content="summary_large_image">',
        `<link rel="icon" type="image/webp" href="${escapeAttribute(SITE_MARK_URL)}">`,
        ...assets.modulePreloads.map(
            (href) => `<link rel="modulepreload" crossorigin href="${escapeAttribute(href)}">`,
        ),
        ...assets.stylesheets.map(
            (href) => `<link rel="stylesheet" crossorigin href="${escapeAttribute(href)}">`,
        ),
        ...assets.headScripts.map(
            (src) => `<script type="module" src="${escapeAttribute(src)}"></script>`,
        ),
        `</head><body${rendered.bodyAttributes === "" ? "" : ` ${rendered.bodyAttributes}`}>${rendered.html}`,
        `<script type="application/json" id="state">${HtmlServer.serializeState(rendered.state)}</script>`,
        `<script type="module" crossorigin src="${escapeAttribute(assets.entryScript)}"></script>`,
        "</body></html>",
    ].join("\n");

const RENDER_FAILED_DOCUMENT = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    "<title>Jake's Cats</title></head>",
    "<body><p>Something went wrong showing this page. Try again in a moment.</p></body></html>",
].join("\n");

/**
 * The page's response: the loaded page sets the status, and a root that failed to render gets
 * a bare 500 that names no cause.
 */
export const pageResponse = (
    rendered: HtmlServer.Rendered<unknown>,
    options: {
        readonly page: Page;
        readonly head: boolean;
        readonly cookies: ReadonlyArray<string>;
        readonly vary: string | undefined;
        readonly assets: ClientAssets;
    },
): Response => {
    const headers = new Headers({
        "cache-control": "private, no-store",
        "content-type": "text/html; charset=utf-8",
    });
    for (const cookie of options.cookies) headers.append("set-cookie", cookie);
    if (options.vary !== undefined) headers.set("vary", options.vary);
    const failed = rendered.model === undefined;
    const status = failed
        ? 500
        : options.page.kind === "NotFound"
          ? 404
          : options.page.phase === "Failed"
            ? 503
            : 200;
    const body = failed ? RENDER_FAILED_DOCUMENT : renderDocument(rendered, options.assets);
    return new Response(options.head ? null : body, { status, headers });
};

/**
 * The Worker's request path: `/api/*` goes to the backend, a request for anything but a page
 * gets a bare 404, and every page renders per request.
 */
export const handleCatsRequest = (
    request: Request,
    env: CatsWorkerEnv,
    assets: ClientAssets,
): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return env.CATS.fetch(request);
    if (request.method !== "GET" && request.method !== "HEAD") {
        return Promise.resolve(
            new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } }),
        );
    }
    const document = classifyDocumentRequest(request, url);
    if (!document.page) {
        return Promise.resolve(
            new Response(null, {
                status: 404,
                headers: new Headers(document.vary === undefined ? {} : { vary: document.vary }),
            }),
        );
    }
    const { route, routable } = resolveCatsUrl(url.pathname);
    const cookies: Array<string> = [];
    const transport = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request, _url, signal) =>
            HttpClientRequest.toWeb(request, { signal }).pipe(
                Effect.flatMap((native) => Effect.tryPromise(() => env.CATS.fetch(native))),
                Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
                Effect.mapError(
                    (cause) =>
                        new HttpClientError.HttpClientError({
                            reason: new HttpClientError.TransportError({ request, cause }),
                        }),
                ),
            ),
        ),
    );
    return Effect.runPromise(
        Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const initialPage = yield* loadPage(route, now, {
                origin: url.origin,
                cookie: request.headers.get("cookie") ?? "",
                onSetCookie: (cookie) => cookies.push(cookie),
            }).pipe(Effect.catch(() => Effect.succeed(pageFailure(route, now))));
            const rendered = yield* HtmlServer.renderToHtml(App, { route, initialPage });
            if (rendered.model === undefined) {
                yield* Effect.logError("The Cats page failed to render", {
                    failures: rendered.failures.length,
                });
            }
            return pageResponse(rendered, {
                page: initialPage,
                head: request.method === "HEAD",
                cookies,
                vary: document.vary,
                assets,
            });
        }).pipe(
            Effect.provide(
                Layer.merge(
                    Router.static({
                        routes: CatsRoute,
                        url: routable
                            ? routerUrl(url.pathname, url.search)
                            : CatsRoute.print(route),
                    }),
                    transport,
                ),
            ),
        ),
    );
};
