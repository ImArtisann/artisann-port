import { Weather } from "@artisann-port/presence/api";
import { ApiUnavailable } from "@artisann-port/presence/api-errors";
import { Query } from "effect/ui";
import * as Effect from "effect/Effect";
import { PortfolioApi, PortfolioTag } from "../studio/content.ts";

/** Dallas weather from `GET /api/weather`. Browser-only. */
export class GetWeather extends Query.Service<GetWeather>()("portfolio/GetWeather", {
    success: Weather,
    error: ApiUnavailable,
    staleTime: "15 minutes",
    refetchInterval: "15 minutes",
    tags: [PortfolioTag],
    server: false,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* PortfolioApi;

            return () =>
                api.readWeather.pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("Dallas weather is unavailable", error.cause),
                    ),
                    Effect.mapError((error) => new ApiUnavailable({ operation: error.operation })),
                    Effect.withSpan("GetWeather"),
                );
        }),
    );
}
