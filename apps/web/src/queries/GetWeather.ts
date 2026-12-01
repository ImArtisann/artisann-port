import { Weather } from "@artisann-port/presence/api";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import { ApiError, PortfolioHttp } from "../lib/api-client.ts";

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
