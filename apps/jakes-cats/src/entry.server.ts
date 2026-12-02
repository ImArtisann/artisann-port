/// <reference types="@effect/ui/html/HtmlServerViteDocument" />
import { Router } from "@effect/ui";
import { HtmlServer } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { document } from "virtual:@effect/ui/document";
import type { PageStatus } from "#domain/PageStatus";
import { App, type AppModel } from "./App.ts";
import { classifyDocumentRequest } from "./document/DocumentRequest.ts";
import { AppRoute, resolveAppUrl, routerUrl } from "./routes.ts";

/**
 * Longer than the API client's own 15 second timeout, so a slow backend fails the page with a
 * 503, as before, rather than rendering its loading state.
 */
const RENDER_BUDGET = "16 seconds";

const RENDER_FAILED_DOCUMENT = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    "<title>Jake's Cats</title></head>",
    "<body><p>Something went wrong showing this page. Try again in a moment.</p></body></html>",
].join("\n");

/** The response status for what the page shows; a load that never settled failed. */
const STATUS: Readonly<Record<PageStatus, number>> = {
    Shown: 200,
    Missing: 404,
    Failed: 503,
    Loading: 503,
};

/**
 * The page's response, with the status of what the root says the page shows. A failed root, or a
 * failed page below it, gets a bare 500 that names no cause.
 */
export const pageResponse = (
    rendered: HtmlServer.Rendered<AppModel>,
    options: {
        readonly cookies: ReadonlyArray<string>;
        readonly vary: Option.Option<string>;
        readonly document: (rendered: HtmlServer.Rendered<AppModel>) => string;
    },
): Response => {
    const headers = new Headers({
        "cache-control": "private, no-store",
        "content-type": "text/html; charset=utf-8",
    });

    for (const cookie of options.cookies) headers.append("set-cookie", cookie);

    Option.map(options.vary, (vary) => headers.set("vary", vary));

    if (rendered.model === undefined || rendered.failures.length > 0)
        return new Response(RENDER_FAILED_DOCUMENT, { status: 500, headers });

    return new Response(options.document(rendered), {
        status: STATUS[rendered.model.status],
        headers,
    });
};

/**
 * The render's `HttpClient`: the Worker's backend transport at the page's origin with the
 * visitor's cookie, collecting each answer's `Set-Cookie` lines, exactly as the backend sent
 * them, for the page's response.
 */
const visitorClient = (
    backend: HttpClient.HttpClient,
    origin: string,
    cookie: string,
    cookies: Ref.Ref<ReadonlyArray<string>>,
) =>
    backend.pipe(
        HttpClient.mapRequest(HttpClientRequest.prependUrl(origin)),
        HttpClient.mapRequest(HttpClientRequest.setHeader("cookie", cookie)),
        HttpClient.tap((response) =>
            Ref.update(cookies, (set) => [
                ...set,
                ...Option.match(HttpClientResponse.toWeb(response), {
                    onNone: () => [],
                    onSome: (native) => native.headers.getSetCookie(),
                }),
            ]),
        ),
    );

/**
 * Renders the app for one request with the visitor's cookie, and answers with its status, the
 * backend's `Set-Cookie`, and no caching.
 */
const renderPage = Effect.fn("CatsPage.render")(function* (
    request: HttpServerRequest.HttpServerRequest,
) {
    if (request.method !== "GET" && request.method !== "HEAD")
        return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });

    const url = new URL(request.originalUrl);

    const negotiated = classifyDocumentRequest(url, {
        accept: Option.fromNullishOr(request.headers.accept),
        destination: Option.fromNullishOr(request.headers["sec-fetch-dest"]),
    });

    if (!negotiated.page)
        return new Response(null, {
            status: 404,
            headers: Option.match(negotiated.vary, {
                onNone: () => new Headers(),
                onSome: (vary) => new Headers({ vary }),
            }),
        });

    const { route, routable } = resolveAppUrl(url.pathname);
    const backend = yield* HttpClient.HttpClient;

    const cookies = yield* Ref.make<ReadonlyArray<string>>([]);
    const client = visitorClient(backend, url.origin, request.headers.cookie ?? "", cookies);

    const rendered = yield* HtmlServer.renderToHtml(App, { route }, { budget: RENDER_BUDGET }).pipe(
        Effect.provide(
            Layer.merge(
                Router.static({
                    routes: AppRoute,
                    url: routable ? routerUrl(url.pathname, url.search) : AppRoute.print(route),
                }),
                Layer.succeed(HttpClient.HttpClient, client),
            ),
        ),
    );

    if (rendered.model === undefined || rendered.failures.length > 0)
        yield* Effect.logError("The Cats page failed to render", {
            failed: rendered.failures.map(({ path }) => path),
        });

    return pageResponse(rendered, {
        cookies: yield* Ref.get(cookies),
        vary: negotiated.vary,
        document,
    });
});

const page = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    Effect.map(renderPage(request), (response) => HttpServerResponse.raw(response)),
);

/**
 * A path with a malformed escape matches no route, as the router decodes it first; it gets the
 * 404 page like any other unknown path.
 */
const UndecodablePaths = HttpRouter.middleware<{ handles: HttpServerError.HttpServerError }>()(
    (app) => Effect.catchReason(app, "HttpServerError", "RouteNotFound", () => page),
    { global: true },
);

/** Every request the Worker passes on is a page: it answers `/api` first. */
export default Layer.merge(HttpRouter.add("*", "*", page), UndecodablePaths);

/** Cats renders every request with the visitor's cookie, so no page is prerendered. */
export const prerender: ReadonlyArray<string> = [];
