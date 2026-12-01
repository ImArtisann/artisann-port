import * as Domain from "@alchemy.run/domain";
import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { PortfolioApi } from "@artisann-port/portfolio-domain/portfolio.api";
import { Weather } from "@artisann-port/presence/api";
import { GithubSnapshot } from "@artisann-port/presence/github-schema";
import { Query } from "@effect/ui";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as Socket from "effect/socket/Socket";
import { ApiError, PortfolioHttp } from "../lib/api-client.ts";
import { PresenceState, presenceStream } from "../lib/presence-client.ts";

export class GetGithubActivity extends Query.Service<GetGithubActivity>()(
    "portfolio/GetGithubActivity",
    {
        success: GithubSnapshot,
        error: ApiError,
        staleTime: "15 minutes",
        refetchInterval: "15 minutes",
    },
) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;
            return () => http.github;
        }),
    );
}

export class GetWeather extends Query.Service<GetWeather>()("portfolio/GetWeather", {
    success: Weather,
    error: ApiError,
    staleTime: "15 minutes",
    refetchInterval: "15 minutes",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;
            return () => http.weather;
        }),
    );
}

/** The native presence socket at the page's `/presence`; it reconnects on its own. */
export class LivePresence extends Query.StreamService<LivePresence>()("portfolio/LivePresence", {
    success: PresenceState,
}) {
    static readonly layer = this.toLayer(() =>
        Stream.suspend(() => {
            const endpoint = new URL("/presence", location.origin);
            endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
            return presenceStream(endpoint.href);
        }),
    );
}

export const PublishedState = Schema.Struct({ content: SiteContent, revision: Schema.Finite });
export type PublishedState = typeof PublishedState.Type;

/** The public `PublishedContent` Domain view of the site's content. */
export class PublishedContentFeed extends Context.Service<
    PublishedContentFeed,
    {
        /** Each published state; a key with no published content yet sends nothing. */
        readonly watch: Stream.Stream<PublishedState, unknown>;
    }
>()("portfolio/PublishedContentFeed") {
    /**
     * Builds `client` on the first watch and shares it for the life of the feed, so a render
     * that never watches, such as the server's, never builds it.
     */
    static readonly make = (client: Layer.Layer<Layer.Success<typeof PortfolioApi.layerClient>>) =>
        Layer.effect(
            this,
            Effect.gen(function* () {
                const scope = yield* Scope.Scope;
                const shared = yield* Effect.cached(
                    Effect.map(
                        Layer.buildWithScope(client, scope),
                        Context.get(PortfolioApi.Client),
                    ),
                );
                return {
                    watch: Stream.unwrap(
                        Effect.map(shared, (api) => api.PublishedContent.watch("site-content")),
                    ).pipe(
                        Stream.filterMap(({ state }) =>
                            state === null || state === undefined
                                ? Result.failVoid
                                : Result.succeed(state),
                        ),
                    ),
                };
            }),
        );

    /** The page's own origin; each watch opens its own socket there. */
    static readonly layer = Layer.unwrap(
        Effect.map(Effect.service(HttpClient.HttpClient), (http) =>
            PublishedContentFeed.make(
                Layer.suspend(() =>
                    PortfolioApi.layerClient.pipe(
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
