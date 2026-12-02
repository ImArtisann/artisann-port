/// <reference types="@effect/ui/html/HtmlServerViteDocument" />
import type { SiteContent } from "@artisann-port/portfolio-domain/content";
import { HtmlServer } from "@effect/ui/html";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import type * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { document } from "virtual:@effect/ui/document";
import { classifyDocumentRequest, type DocumentVary } from "./document-request.ts";
import type { ApiError } from "./lib/api-client.ts";
import { NOTES_SETTINGS } from "./lib/notes-settings.ts";
import { loadSiteContent } from "./lib/site-content.ts";
import { PortfolioPage } from "./PortfolioPage.ts";

/**
 * The page, which waits for nothing: the photos, GitHub, weather and presence show their loading
 * state and the browser fetches them. The props ride along in the state for
 * `HtmlHydrate.decodeProps`.
 */
const renderPage = Effect.fn("renderPage")(function* (initialContent: SiteContent) {
    const rendered = yield* HtmlServer.renderToHtml(
        PortfolioPage,
        {
            initialContent,
            year: DateTime.getPartUtc(yield* DateTime.now, "year"),
            ...NOTES_SETTINGS,
        },
        { budget: 0, static: true, includeProps: true },
    );

    if (rendered.model === undefined || rendered.failures.length > 0) {
        yield* Effect.logError("The portfolio page failed to render", {
            failures: rendered.failures.length,
        });

        return HttpServerResponse.text("Internal server error", { status: 500 });
    }

    return HttpServerResponse.text(document(rendered), {
        contentType: "text/html; charset=utf-8",
    });
});

const varyHeaders = (vary: Option.Option<DocumentVary>): Readonly<Record<string, string>> =>
    Option.match(vary, { onNone: () => ({}), onSome: (value) => ({ vary: value }) });

const notFound = (vary: Option.Option<DocumentVary>) =>
    HttpServerResponse.text("Not found", {
        status: 404,
        contentType: "text/plain;charset=UTF-8",
        headers: varyHeaders(vary),
    });

/**
 * Every request the Worker passes on, and every one the dev server doesn't answer: `/` renders
 * for GET and HEAD, other methods on it get 405, and other paths get a 404 that is bare for an
 * asset or a fetch that doesn't want HTML.
 */
const respond = (initialContent: Effect.Effect<SiteContent, ApiError>) =>
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
        const url = new URL(request.originalUrl, "http://localhost");

        if (request.method !== "GET" && request.method !== "HEAD")
            return Effect.succeed(
                url.pathname === "/"
                    ? HttpServerResponse.text("Method not allowed", {
                          status: 405,
                          contentType: "text/plain;charset=UTF-8",
                          headers: { allow: "GET, HEAD" },
                      })
                    : notFound(Option.none()),
            );

        const negotiated = classifyDocumentRequest(url, {
            accept: Option.fromNullishOr(request.headers.accept),
            destination: Option.fromNullishOr(request.headers["sec-fetch-dest"]),
        });

        if (negotiated.kind === "resource")
            return Effect.succeed(
                HttpServerResponse.empty({ status: 404, headers: varyHeaders(negotiated.vary) }),
            );

        return url.pathname === "/"
            ? Effect.flatMap(initialContent, renderPage)
            : Effect.succeed(notFound(negotiated.vary));
    });

/**
 * `/`, rendered per request in dev and by the Worker, and prerendered in a build, behind the same
 * request policy everywhere. The content is loaded once per server: once per Worker isolate, and
 * once for the whole prerender.
 */
export default Layer.unwrap(
    Effect.map(Effect.cached(loadSiteContent()), (initialContent) => {
        const page = respond(initialContent).pipe(
            Effect.provide(FetchHttpClient.layer),
            HttpMiddleware.withLoggerDisabled,
        );

        // A path with a malformed escape matches no route, as the router decodes it first.
        const undecodablePaths = HttpRouter.middleware<{
            handles: HttpServerError.HttpServerError;
        }>()((app) => Effect.catchReason(app, "HttpServerError", "RouteNotFound", () => page), {
            global: true,
        });

        return Layer.merge(HttpRouter.add("*", "*", page), undecodablePaths);
    }),
);

export const prerender = ["/"];
