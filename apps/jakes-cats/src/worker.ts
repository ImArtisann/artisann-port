import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import Pages from "./entry.server.ts";

export interface CatsWorkerEnv {
    /** The service binding to `CatsBackend`. */
    readonly CATS: { readonly fetch: (request: Request) => Promise<Response> };
}

const pages = HttpRouter.toWebHandler(Pages, { disableLogger: true });

/** The `CATS` binding as the `HttpClient` the page render reaches the backend through. */
const backendTransport = (cats: CatsWorkerEnv["CATS"]) =>
    HttpClient.make((request, _url, signal) =>
        HttpClientRequest.toWeb(request, { signal }).pipe(
            Effect.flatMap((native) => Effect.tryPromise(() => cats.fetch(native))),
            Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
            Effect.mapError(
                (cause) =>
                    new HttpClientError.HttpClientError({
                        reason: new HttpClientError.TransportError({ request, cause }),
                    }),
            ),
        ),
    );

/**
 * The Cloudflare Worker around the page router: `/api/*` goes to the backend untouched, and every
 * other request that no static asset answered renders a page over the `CATS` binding.
 */
export default {
    fetch: (request: Request, env: CatsWorkerEnv): Promise<Response> => {
        const { pathname } = new URL(request.url);

        return pathname === "/api" || pathname.startsWith("/api/")
            ? env.CATS.fetch(request)
            : pages.handler(
                  request,
                  Context.make(HttpClient.HttpClient, backendTransport(env.CATS)),
              );
    },
};
