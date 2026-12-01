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

/** Live heart counts from the public `PhotoCounts` Domain view. */
export class PhotoCountsFeed extends Context.Service<
    PhotoCountsFeed,
    {
        /** Each stored count of the photo; a missing state sends nothing. */
        readonly watch: (key: string) => Stream.Stream<number, unknown>;
    }
>()("cats/PhotoCountsFeed") {
    /**
     * Builds `client` on the first watch and shares it for the life of the feed, so a render
     * that never watches, such as the server's, never builds it.
     */
    static readonly make = (client: Layer.Layer<Layer.Success<typeof CatsApi.layerClient>>) =>
        Layer.effect(
            this,
            Effect.gen(function* () {
                const scope = yield* Scope.Scope;
                const shared = yield* Effect.cached(
                    Effect.map(Layer.buildWithScope(client, scope), Context.get(CatsApi.Client)),
                );
                return {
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
                };
            }),
        );

    /** The page's own origin; each live read opens its own socket there. */
    static readonly layer = Layer.unwrap(
        Effect.map(Effect.service(HttpClient.HttpClient), (http) =>
            PhotoCountsFeed.make(
                Layer.suspend(() =>
                    CatsApi.layerClient.pipe(
                        Layer.provide(Domain.protocolWebSocket(`${location.origin}/api/domain`)),
                        Layer.provide([
                            Layer.succeed(HttpClient.HttpClient, http),
                            Socket.layerWebSocketConstructorGlobal,
                        ]),
                    ),
                ),
            ),
        ),
    );
}
