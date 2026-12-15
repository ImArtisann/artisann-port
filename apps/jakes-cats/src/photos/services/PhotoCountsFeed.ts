import type { CatPhotoKey } from "#domain/Contracts";
import { CatsApi } from "@artisann-port/cats-domain/cats.api";
import * as Domain from "@alchemy.run/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as Socket from "effect/socket/Socket";

/** The Domain client of the public `PhotoCounts` view, over the app's `HttpClient`. */
export type PhotoCountsClient = (
    http: HttpClient.HttpClient,
) => Layer.Layer<Layer.Success<typeof CatsApi.layerClient>>;

/** The page's own origin; each live read opens its own socket there. */
const browserClient: PhotoCountsClient = (http) =>
    CatsApi.layerClient.pipe(
        Layer.provide(Domain.protocolWebSocket(`${location.origin}/api/domain`)),
        Layer.provide([
            Layer.succeed(HttpClient.HttpClient, http),
            Socket.layerWebSocketConstructorGlobal,
        ]),
    );

/** Live heart counts from the public `PhotoCounts` Domain view. */
export class PhotoCountsFeed extends Context.Service<
    PhotoCountsFeed,
    {
        /** Each stored count of the photo; a missing state sends nothing. */
        readonly watch: (key: CatPhotoKey) => Stream.Stream<number, unknown>;
    }
>()("cats/PhotoCountsFeed") {
    /**
     * Builds the client on the first watch and shares it for the life of the feed, so a render
     * that never watches, such as the server's, never builds it.
     */
    static readonly make = (client: PhotoCountsClient) =>
        Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient;
            const scope = yield* Scope.Scope;

            const shared = yield* Effect.cached(
                Effect.map(
                    Layer.buildWithScope(
                        Layer.suspend(() => client(http)),
                        scope,
                    ),
                    Context.get(CatsApi.Client),
                ),
            );

            return PhotoCountsFeed.of({
                watch: (key) =>
                    Stream.unwrap(
                        Effect.map(shared, (counts) => counts.PhotoCounts.watch(key)),
                    ).pipe(
                        Stream.filterMap(({ state }) =>
                            state === null || state === undefined
                                ? Result.failVoid
                                : Result.succeed(state.likes),
                        ),
                    ),
            });
        });

    static readonly layerWith = (client: PhotoCountsClient) =>
        Layer.effect(this, this.make(client));

    static readonly layer = Layer.effect(this, this.make(browserClient));
}
