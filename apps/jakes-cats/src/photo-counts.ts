import { CatsApi } from "@artisann-port/cats-domain/cats.api";
import * as Domain from "@alchemy.run/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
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
     * Each watch opens its own socket on the page's origin, so building this Layer touches no
     * browser global and the server render can build it without ever watching.
     */
    static readonly layer = Layer.effect(
        this,
        Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient;
            return {
                watch: (key) =>
                    Stream.unwrap(
                        Effect.map(CatsApi.Client, (client) => client.PhotoCounts.watch(key)),
                    ).pipe(
                        Stream.filterMap(({ state }) =>
                            state === null || state === undefined
                                ? Result.failVoid
                                : Result.succeed(state.likes),
                        ),
                        Stream.provide(
                            CatsApi.layerClient.pipe(
                                Layer.provide(
                                    Domain.protocolWebSocket(`${location.origin}/api/domain`),
                                ),
                                Layer.provide([
                                    Layer.succeed(HttpClient.HttpClient, http),
                                    Socket.layerWebSocketConstructorGlobal,
                                ]),
                            ),
                        ),
                    ),
            };
        }),
    );
}
