/// <reference types="@effect/ui/html/HtmlServerViteDocument" />
import { Router } from "@effect/ui";
import { HtmlServer } from "@effect/ui/html";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { document } from "virtual:@effect/ui/document";
import { App } from "./App.ts";
import { classifyDocumentRequest } from "./document/DocumentRequest.ts";
import { AppRoute, resolveAppUrl, routerUrl } from "./routes.ts";

/** The `CATS` service binding to `CatsBackend`, which the Worker passes with each request. */
export class CatsBinding extends Context.Service<
    CatsBinding,
    { readonly fetch: (request: Request) => Promise<Response> }
>()("cats/CatsBinding") {}

/** What the backend answered while a page rendered, which sets the page's status. */
type BackendOutcome = "Answered" | "Missing" | "Failed";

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

const outcomeOf = (path: string, status: number): Option.Option<BackendOutcome> => {
    if (status >= 200 && status < 300) return Option.none();

    return Option.some(status === 404 && path.startsWith("/api/photo/") ? "Missing" : "Failed");
};

/**
 * The page's response: a root that failed to render gets a bare 500 that names no cause, a missing
 * page or photo a 404, and a page whose data the backend didn't give a 503.
 */
export const pageResponse = (
    rendered: HtmlServer.Rendered<unknown>,
    options: {
        readonly route: AppRoute;
        readonly outcome: BackendOutcome;
        readonly cookies: ReadonlyArray<string>;
        readonly vary: Option.Option<string>;
        readonly document: (rendered: HtmlServer.Rendered<unknown>) => string;
    },
): Response => {
    const headers = new Headers({
        "cache-control": "private, no-store",
        "content-type": "text/html; charset=utf-8",
    });

    for (const cookie of options.cookies) headers.append("set-cookie", cookie);

    Option.map(options.vary, (vary) => headers.set("vary", vary));

    if (rendered.model === undefined)
        return new Response(RENDER_FAILED_DOCUMENT, { status: 500, headers });

    const missing = Predicate.isTagged(options.route, "NotFound") || options.outcome === "Missing";
    const status = missing ? 404 : options.outcome === "Failed" ? 503 : 200;

    return new Response(options.document(rendered), { status, headers });
};

/**
 * The backend as the render's `HttpClient`: calls reach `CATS` at the page's origin with the
 * visitor's cookie, and each answer is recorded with the cookies it sets.
 */
const backendClient = (
    cats: CatsBinding["Service"],
    origin: string,
    cookie: string,
    record: {
        readonly outcome: Ref.Ref<BackendOutcome>;
        readonly cookies: Ref.Ref<ReadonlyArray<string>>;
    },
) => {
    const failed = Ref.set(record.outcome, "Failed");

    return HttpClient.make((request, url, signal) =>
        HttpClientRequest.toWeb(request, { signal }).pipe(
            Effect.flatMap((native) => Effect.tryPromise(() => cats.fetch(native))),
            Effect.tap((response) =>
                Effect.all([
                    Ref.update(record.cookies, (cookies) => [
                        ...cookies,
                        ...response.headers.getSetCookie(),
                    ]),
                    Option.match(outcomeOf(url.pathname, response.status), {
                        onNone: () => Effect.void,
                        onSome: (outcome) => Ref.set(record.outcome, outcome),
                    }),
                ]),
            ),
            Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
            Effect.tapError(() => failed),
            Effect.onInterrupt(() => failed),
            Effect.mapError(
                (cause) =>
                    new HttpClientError.HttpClientError({
                        reason: new HttpClientError.TransportError({ request, cause }),
                    }),
            ),
        ),
    ).pipe(
        HttpClient.mapRequest(HttpClientRequest.prependUrl(origin)),
        HttpClient.mapRequest(HttpClientRequest.setHeader("cookie", cookie)),
    );
};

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

    const negotiated = classifyDocumentRequest(url.pathname, {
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
    const cats = yield* CatsBinding;

    const record = {
        outcome: yield* Ref.make<BackendOutcome>("Answered"),
        cookies: yield* Ref.make<ReadonlyArray<string>>([]),
    };

    const client = backendClient(cats, url.origin, request.headers.cookie ?? "", record);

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

    if (rendered.model === undefined)
        yield* Effect.logError("The Cats page failed to render", {
            failures: rendered.failures.length,
        });

    return pageResponse(rendered, {
        route,
        outcome: yield* Ref.get(record.outcome),
        cookies: yield* Ref.get(record.cookies),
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
