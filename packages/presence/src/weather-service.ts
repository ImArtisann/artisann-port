import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ApiUnavailable } from "./api-errors.ts";
import type { Weather } from "./api.ts";

const WEATHER_URL =
    "https://api.open-meteo.com/v1/forecast?latitude=32.7767&longitude=-96.7970&current=temperature_2m";

const forecastOptions = {
    redirect: "error",
    cf: { cacheEverything: true, cacheTtlByStatus: { "200": 300, "300-599": -1 } },
} as const;

const CurrentTemperature = Schema.Struct({
    current: Schema.Struct({ temperature_2m: Schema.Finite }),
    current_units: Schema.Struct({ temperature_2m: Schema.NonEmptyString }),
});

/** Fixed Open-Meteo provider; no caller-controlled URL or coordinates. */
export class WeatherService extends Context.Service<
    WeatherService,
    { readonly get: Effect.Effect<Weather, ApiUnavailable> }
>()("Weather.Service", {
    make: Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;

        const get = client.get(WEATHER_URL, { headers: { accept: "application/json" } }).pipe(
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap(HttpClientResponse.schemaBodyJson(CurrentTemperature)),
            Effect.timeout("10 seconds"),
            Effect.provideService(FetchHttpClient.RequestInit, forecastOptions),
            // Open-Meteo rejects traceparent and would fail a CORS preflight.
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
            Effect.map((response) => ({
                temperature: response.current.temperature_2m,
                unit: response.current_units.temperature_2m,
            })),
            Effect.tapError((error) => Effect.logWarning("WeatherService.get failed", error._tag)),
            Effect.mapError(() => new ApiUnavailable({ operation: "weather.get" })),
            Effect.withSpan("WeatherService.get"),
        );

        return { get };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

export const WeatherLive = WeatherService.layer;
