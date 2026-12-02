import * as Cloudflare from "@alchemy.run/cloudflare";
import { PortfolioApi } from "@artisann-port/portfolio-domain/portfolio.api";
import { DEFAULT_ASSETS_HOST } from "@artisann-port/assets/config";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Snapshots } from "./database.ts";
import { PortfolioLive } from "./portfolio-runtime.ts";
import { PRESENCE_WEBSOCKET_PATH } from "./config.ts";
import { WriterAuthorization } from "./writer-authorization.ts";
import { BodyByteLimit, readRequestBody } from "./http-body.ts";
import { handlePortfolioHttp, errorResponse, publicCorsHeaders } from "./http-server.ts";
import { CmsContentService } from "./cms-service.ts";
import { PortfolioMigration } from "./content-migration-service.ts";
import { GithubService } from "./github.ts";
import { NotesService } from "./notes-service.ts";
import { PhotosService } from "./photos-service.ts";
import {
    PRESENCE_OBJECT_NAME,
    PresenceService,
    type PresenceNamespace,
} from "./presence-service.ts";
import type { PortfolioWorkerEnvironment } from "./portfolio-bindings.ts";
import { ApiUnavailable } from "./api-errors.ts";
import { socketUpgradeRefusal } from "./presence-socket.ts";
import { WeatherService } from "./weather-service.ts";

const DOMAIN_BODY_LIMIT = BodyByteLimit.make(16 * 1024);

/**
 * Hands a WebSocket upgrade to the native presence object. An unreachable object answers
 * an empty 503, which the browser retries on its own schedule.
 */
const openPresenceSocket = Effect.fn("Portfolio.openPresenceSocket")(function* (
    namespace: PresenceNamespace,
    request: Request,
) {
    const refusal = socketUpgradeRefusal(request);

    if (Option.isSome(refusal)) return new Response(null, { status: refusal.value });

    return yield* Effect.tryPromise({
        try: () => namespace.get(namespace.idFromName(PRESENCE_OBJECT_NAME)).fetch(request),
        catch: () => new ApiUnavailable({ operation: "presence.socket" }),
    }).pipe(
        Effect.tapError((error) =>
            Effect.logWarning("Presence socket unavailable", error.operation),
        ),
        Effect.catchTag("ApiUnavailable", () =>
            Effect.succeed(new Response(null, { status: 503 })),
        ),
    );
});

export default class PortfolioBackend extends Cloudflare.Worker<PortfolioBackend>()(
    "PortfolioBackend",
    Effect.gen(function* () {
        const snapshots = yield* Snapshots;

        return {
            main: import.meta.url,
            compatibility: { flags: ["nodejs_compat"] },
            env: {
                PRESENCE_KV: snapshots,
                CONTENT_WRITER_TOKEN: Config.Redacted("CONTENT_WRITER_TOKEN"),
                ASSETS_HOST: Config.NonEmptyString("ASSETS_HOST").pipe(
                    Config.withDefault(DEFAULT_ASSETS_HOST),
                ),
                DISCORD_NOTES_WEBHOOK_URL: Config.Redacted("DISCORD_NOTES_WEBHOOK_URL"),
                TURNSTILE_SECRET_KEY: Config.Redacted("TURNSTILE_SECRET_KEY"),
                DISCORD_NOTES_CHANNEL_ID: Config.NonEmptyString("DISCORD_NOTES_CHANNEL_ID"),
                WEBSITE_ORIGIN: Config.NonEmptyString("WEBSITE_ORIGIN").pipe(
                    Config.withDefault("https://www.artisann.dev"),
                ),
            },
        };
    }),
    Effect.gen(function* () {
        const api = yield* PortfolioApi;
        const presence = yield* PresenceService;

        // SAFETY: the stack binds the native presence namespace to this Worker.
        const native = (yield* Cloudflare.WorkerEnvironment) as Pick<
            PortfolioWorkerEnvironment,
            "PRESENCE"
        >;

        const httpServices = Context.make(WriterAuthorization, yield* WriterAuthorization).pipe(
            Context.add(CmsContentService, yield* CmsContentService),
            Context.add(PortfolioMigration, yield* PortfolioMigration),
            Context.add(GithubService, yield* GithubService),
            Context.add(HttpClient.HttpClient, yield* HttpClient.HttpClient),
            Context.add(NotesService, yield* NotesService),
            Context.add(PhotosService, yield* PhotosService),
            Context.add(PresenceService, presence),
            Context.add(WeatherService, yield* WeatherService),
        );

        const withPublicCors = (response: HttpServerResponse.HttpServerResponse) =>
            HttpServerResponse.setHeaders(response, publicCorsHeaders);

        /** The public Domain API; a POST body is buffered under its cap before the API reads it. */
        const serveDomainApi = (request: Request) =>
            Match.value(request.method).pipe(
                Match.when("OPTIONS", () =>
                    Effect.succeed(
                        HttpServerResponse.empty({ status: 204, headers: publicCorsHeaders }),
                    ),
                ),
                Match.when("GET", () => api.fetch.pipe(Effect.map(withPublicCors))),
                Match.when("POST", () =>
                    readRequestBody(request, DOMAIN_BODY_LIMIT).pipe(
                        Effect.matchEffect({
                            onFailure: (failure) =>
                                Effect.succeed(HttpServerResponse.fromWeb(errorResponse(failure))),
                            onSuccess: (body) =>
                                api.fetch.pipe(
                                    Effect.provideService(
                                        HttpServerRequest.HttpServerRequest,
                                        HttpServerRequest.fromWeb(
                                            new Request(request.url, {
                                                method: request.method,
                                                headers: request.headers,
                                                body,
                                                signal: request.signal,
                                            }),
                                        ),
                                    ),
                                    Effect.map(withPublicCors),
                                ),
                        }),
                    ),
                ),
                Match.orElse(() =>
                    Effect.succeed(
                        HttpServerResponse.empty({ status: 405, headers: publicCorsHeaders }),
                    ),
                ),
            );

        return {
            fetch: Effect.gen(function* () {
                const current = yield* HttpServerRequest.HttpServerRequest;

                const request = yield* HttpServerRequest.toWeb(current).pipe(
                    Effect.mapError((reason) => new HttpServerError.HttpServerError({ reason })),
                );

                const path = new URL(request.url).pathname;

                if (path === PRESENCE_WEBSOCKET_PATH) {
                    const response = yield* openPresenceSocket(native.PRESENCE, request);

                    return HttpServerResponse.setBody(
                        HttpServerResponse.empty({ status: response.status }),
                        HttpBody.raw(response),
                    );
                }

                if (path === "/api/domain" || path.startsWith("/api/domain/"))
                    return yield* serveDomainApi(request);

                return HttpServerResponse.fromWeb(
                    yield* handlePortfolioHttp(request).pipe(Effect.provideContext(httpServices)),
                );
            }),
        };
    }).pipe(Effect.provide(PortfolioLive)),
) {}
