import * as Domain from "@alchemy.run/domain";
import { PublishedState } from "#domain/Content";
import { PortfolioApi } from "@artisann-port/portfolio-domain/portfolio.api";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as Socket from "effect/socket/Socket";

/** The public `PublishedContent` Domain view of the site's content. */
export class PublishedContentFeed extends Context.Service<
    PublishedContentFeed,
    {
        /** Each published state; a key with no published content yet sends nothing. */
        readonly watch: Stream.Stream<PublishedState, unknown>;
    }
>()("portfolio/PublishedContentFeed") {
    /**
     * Builds the Domain client on the first watch and shares it for the life of the feed, so a
     * render that never watches, such as the server's, never builds it. Each watch opens its own
     * socket at the page's own origin.
     */
    static readonly make = Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient;
        const scope = yield* Scope.Scope;

        const client = Layer.suspend(() =>
            PortfolioApi.layerClient.pipe(
                Layer.provide(Domain.protocolWebSocket(`${location.origin}/api/domain`)),
                Layer.provide([
                    Layer.succeed(HttpClient.HttpClient, http),
                    Socket.layerWebSocketConstructorGlobal,
                ]),
            ),
        );

        const shared = yield* Effect.cached(
            Effect.map(Layer.buildWithScope(client, scope), Context.get(PortfolioApi.Client)),
        );

        return {
            watch: Stream.unwrap(
                Effect.map(shared, (api) => api.PublishedContent.watch("site-content")),
            ).pipe(
                Stream.filterMap(({ state }) =>
                    state === null || state === undefined ? Result.failVoid : Result.succeed(state),
                ),
            ),
        };
    });

    static readonly layer = Layer.effect(this, this.make);
}
