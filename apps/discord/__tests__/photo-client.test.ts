import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { PhotoMutationError } from "@artisann-port/presence/photo-owner-client";
import { photoUrl } from "@artisann-port/presence/photos";
import { BotConfig } from "../src/config.ts";
import { describeError } from "../src/interaction-jobs.ts";
import { BotPhotoClient } from "../src/photo-client.ts";
import { BotPortfolioClient } from "../src/portfolio-client.ts";

const KEY = "life/123456789012345678.webp";

interface Exchange {
    readonly method: string;
    readonly operationId: Option.Option<string>;
    readonly ifMatch: Option.Option<string>;
}

const photoWorld = (exchanges: Array<Exchange>) => {
    const transport = HttpClient.make((request, url) =>
        Effect.sync(() => {
            exchanges.push({
                method: request.method,
                operationId: Option.fromNullishOr(request.headers["x-photo-operation-id"]),
                ifMatch: Option.fromNullishOr(request.headers["if-match"]),
            });

            if (url.pathname !== "/api/writer/photos")
                return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));

            if (request.method === "POST")
                return HttpClientResponse.fromWeb(
                    request,
                    Response.json(
                        {
                            key: KEY,
                            url: `https://assets.example.com/${KEY}`,
                            tag: "life",
                            operationId: request.headers["x-photo-operation-id"],
                            etag: "etag-1",
                        },
                        { status: 201 },
                    ),
                );

            return HttpClientResponse.fromWeb(
                request,
                Response.json(
                    Schema.encodeSync(PhotoMutationError)(
                        new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                    ),
                    { status: 503 },
                ),
            );
        }),
    );

    return BotPhotoClient.layer.pipe(
        Layer.provide(BotPortfolioClient.layer),
        Layer.provide(
            Layer.mergeAll(
                Layer.succeed(HttpClient.HttpClient, transport),
                Layer.succeed(BotConfig, {
                    token: Redacted.make("bot-token"),
                    clientId: "111111111111111111",
                    serverId: "222222222222222222",
                    userId: "333333333333333333",
                    notesChannelId: "444444444444444444",
                    notesWebhookId: "555555555555555555",
                    notesWebhookUrl: Redacted.make(
                        "https://discord.com/api/webhooks/555555555555555555/test",
                    ),
                    portfolioApiUrl: "https://presence.artisann.dev",
                    contentWriterToken: Redacted.make("writer-token"),
                    assetsHost: "assets.example.com",
                }),
            ),
        ),
    );
};

describe("Discord photo owner client", () => {
    it("returns the managed key that the upload reply turns into a public URL", async () => {
        const exchanges: Array<Exchange> = [];

        const key = await Effect.runPromise(
            Effect.gen(function* () {
                const photos = yield* BotPhotoClient;

                return yield* photos.putPhoto(
                    "life",
                    "123456789012345678",
                    new Uint8Array([1, 2, 3]),
                );
            }).pipe(Effect.provide(photoWorld(exchanges))),
        );

        expect(key).toBe(KEY);
        expect(photoUrl(key, "assets.example.com")).toEqual(
            Option.some(`https://assets.example.com/${KEY}`),
        );
    });

    it("reuses one operation ID per confirmed version so a reconciled retry can resume it", async () => {
        const exchanges: Array<Exchange> = [];
        const reconciledOperationId = "discord:delete:life:123456789012345678:etag-1";

        const failures = await Effect.runPromise(
            Effect.gen(function* () {
                const photos = yield* BotPhotoClient;

                const first = yield* photos
                    .deletePhoto("life", "123456789012345678", "etag-1")
                    .pipe(Effect.flip);

                const retry = yield* photos
                    .deletePhoto("life", "123456789012345678", "etag-1")
                    .pipe(Effect.flip);

                const changed = yield* photos
                    .deletePhoto("life", "123456789012345678", "etag-2")
                    .pipe(Effect.flip);

                return { first, retry, changed };
            }).pipe(Effect.provide(photoWorld(exchanges))),
        );

        const deletes = exchanges.filter((exchange) => exchange.method === "DELETE");
        expect(deletes).toEqual([
            {
                method: "DELETE",
                operationId: Option.some(reconciledOperationId),
                ifMatch: Option.some("etag-1"),
            },
            {
                method: "DELETE",
                operationId: Option.some(reconciledOperationId),
                ifMatch: Option.some("etag-1"),
            },
            {
                method: "DELETE",
                operationId: Option.some("discord:delete:life:123456789012345678:etag-2"),
                ifMatch: Option.some("etag-2"),
            },
        ]);
        expect(failures.first.operationId).toBe(reconciledOperationId);
        expect(failures.retry.operationId).toBe(reconciledOperationId);
        expect(describeError(failures.first)).toContain(
            `reconcile operation ${reconciledOperationId}`,
        );
    });
});
