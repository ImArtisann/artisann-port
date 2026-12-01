/// <reference types="@effect/ui/html/HtmlServerViteDocument" />
import type { SiteContent } from "@artisann-port/portfolio-domain/content";
import { HtmlServer } from "@effect/ui/html";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { document } from "virtual:@effect/ui/document";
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

/**
 * `/`, rendered per request in dev and by the Worker, and prerendered in a build. The content is
 * loaded once per server: once per Worker isolate, and once for the whole prerender.
 */
export default Layer.unwrap(
    Effect.map(Effect.cached(Effect.tryPromise(loadSiteContent)), (initialContent) =>
        HttpRouter.add(
            "GET",
            "/",
            Effect.flatMap(initialContent, renderPage).pipe(
                Effect.provide(FetchHttpClient.layer),
                HttpMiddleware.withLoggerDisabled,
            ),
        ),
    ),
);

export const prerender = ["/"];
