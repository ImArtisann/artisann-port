import { PORTFOLIO_API_ORIGIN, isPortfolioApiOrigin } from "@artisann-port/presence/config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { PortfolioHttp } from "./api-client.ts";

export const loadSiteContent = Effect.fn("loadSiteContent")(function* () {
    const configured = (import.meta.env.PUBLIC_PORTFOLIO_API_URL ?? PORTFOLIO_API_ORIGIN).trim();

    if (!isPortfolioApiOrigin(configured))
        return yield* Effect.die(
            new Error("PUBLIC_PORTFOLIO_API_URL must be a valid portfolio API origin"),
        );

    return yield* PortfolioHttp.use((http) => http.content).pipe(
        Effect.provide(
            PortfolioHttp.layer(new URL(configured).origin).pipe(
                Layer.provide(FetchHttpClient.layer),
            ),
        ),
    );
});
