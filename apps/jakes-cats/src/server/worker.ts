import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/cloudflare/Domain";
import { Photo } from "@artisann-port/cats-domain/photo.aggregate";
import { PhotoIndex } from "@artisann-port/cats-domain/photo-index.projection";
import { Cats } from "@artisann-port/cats-domain/cats.model";
import { CatsApi } from "@artisann-port/cats-domain/cats.api";
import { DEFAULT_ASSETS_HOST } from "@artisann-port/assets/config";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { CatsWorkerEnv } from "../env.ts";
import { Likes } from "./database.ts";
import { handleCatsRequest } from "./http.ts";
import { authorityMode, type AuthorityMode } from "./hearts-service.ts";
import { jsonResponse } from "./json-response.ts";
import { CatsServerLive } from "./layer.ts";
import { PhotoIndexLive } from "./photo-index.ts";
import { readOrMintVisitor } from "./visitor.ts";

const CatsLive = Cats.layer(PhotoIndexLive).pipe(
    Layer.provide(DomainCloudflare.layerDurableObjects()),
);

export default class CatsBackend extends Cloudflare.Worker<CatsBackend>()(
    "CatsBackend",
    Effect.gen(function* () {
        const likes = yield* Likes;

        return {
            main: import.meta.url,
            env: {
                LIKES: likes,
                IMAGES: Cloudflare.Images.Images("IMAGES"),
                CONTENT_WRITER_TOKEN: Config.Redacted("CONTENT_WRITER_TOKEN"),
                ASSETS_HOST: Config.NonEmptyString("ASSETS_HOST").pipe(
                    Config.withDefault(DEFAULT_ASSETS_HOST),
                ),
                PORTFOLIO_ORIGIN: Config.NonEmptyString("PORTFOLIO_ORIGIN").pipe(
                    Config.withDefault("https://presence.artisann.dev"),
                ),
            },
        };
    }),
    Effect.gen(function* () {
        const publicApi = yield* CatsApi;

        // Handlers may require only Worker services, so they reach this isolate's Domain model here.
        const domain = Context.make(Photo, yield* Photo).pipe(
            Context.add(PhotoIndex.Progress, yield* PhotoIndex.Progress),
        );

        const countsUnavailable = Effect.sync(() =>
            HttpServerResponse.fromWeb(jsonResponse({ message: "Hearts unavailable" }, 503)),
        );

        /** What `/api/domain` answers in each mode: only the Domain authority serves its counts. */
        const countsView: Readonly<Record<AuthorityMode, typeof publicApi.fetch>> = {
            source: countsUnavailable,
            fenced: countsUnavailable,
            domain: publicApi.fetch,
        };

        return {
            fetch: Effect.gen(function* () {
                const current = yield* HttpServerRequest.HttpServerRequest;
                const request = yield* HttpServerRequest.toWeb(current);
                const native = yield* Cloudflare.WorkerEnvironment;
                // SAFETY: CatsBackend's env plus the stack's native bindings define this exact surface.
                const env = native as CatsWorkerEnv;
                const path = new URL(request.url).pathname;

                // `/api/domain` and every path below it.
                if (
                    Schema.is(Schema.String.check(Schema.isPattern(/^\/api\/domain(?:\/|$)/u)))(
                        path,
                    )
                ) {
                    const response = yield* countsView[yield* authorityMode(env.LIKES)];

                    const visitor = readOrMintVisitor(request);

                    return Option.match(visitor.cookie, {
                        onNone: () => response,
                        onSome: (cookie) =>
                            HttpServerResponse.setHeader(response, "set-cookie", cookie),
                    });
                }

                const response = yield* handleCatsRequest(
                    request,
                    Redacted.make(env.CONTENT_WRITER_TOKEN),
                ).pipe(Effect.provide(CatsServerLive));

                return HttpServerResponse.fromWeb(response);
            }).pipe(
                Effect.provideContext(domain),
                // The cause is logged by tag only: its values could carry a visitor or a payload.
                Effect.catchCause((cause) =>
                    Effect.logError("A Cats backend request failed", {
                        reasons: cause.reasons.map((reason) =>
                            Cause.isFailReason(reason) ? reason.error._tag : reason._tag,
                        ),
                    }).pipe(
                        Effect.as(
                            HttpServerResponse.fromWeb(
                                jsonResponse({ message: "Deck unavailable" }, 503),
                            ),
                        ),
                    ),
                ),
            ),
        };
    }).pipe(Effect.provide(CatsLive)),
) {}
