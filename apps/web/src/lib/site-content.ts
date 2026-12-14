import { PORTFOLIO_API_ORIGIN, isPortfolioApiOrigin } from "@artisann-port/presence/config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { portfolioRequests } from "./api-client.ts";

export const loadSiteContent = Effect.fn("loadSiteContent")(function* () {
    const configured = (import.meta.env.PUBLIC_PORTFOLIO_API_URL ?? PORTFOLIO_API_ORIGIN).trim();

    if (!isPortfolioApiOrigin(configured))
        return yield* Effect.die(
            new Error("PUBLIC_PORTFOLIO_API_URL must be a valid portfolio API origin"),
        );

    return yield* portfolioRequests.pipe(
        Effect.flatMap(({ readSiteContent }) => readSiteContent),
        Effect.updateService(
            HttpClient.HttpClient,
            HttpClient.mapRequest(HttpClientRequest.prependUrl(new URL(configured).origin)),
        ),
        Effect.provide(FetchHttpClient.layer),
    );
});
