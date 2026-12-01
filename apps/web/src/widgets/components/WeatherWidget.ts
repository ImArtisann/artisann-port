import { Card } from "#components/Card";
import { CARD_CONTENT, CARD_HEADER } from "#components/Classes";
import { Icon } from "#components/Icon";
import { latestValue } from "#domain/LatestResult";
import { GetWeather } from "#queries/GetWeather";
import { Component } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { SunCloud02Icon } from "@hugeicons-pro/core-solid-rounded";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";

export const WeatherWidgetNoDeps = Html.component({
    name: "WeatherWidget",
    model: Schema.Struct({}),
    message: Schema.Never,
    queries: { weather: { query: GetWeather, args: () => ({}) } },
}).make({
    init: () => ({}),
    update: {},
    view: (h) => {
        const result = h.queries.weather;
        const reading = latestValue(result);

        const status = Option.isNone(reading)
            ? AsyncResult.isInitial(result)
                ? "Waiting for weather"
                : "Weather unavailable"
            : AsyncResult.isFailure(result)
              ? "Last reading, refresh failed"
              : null;

        return Card(h, "h-full gap-3 [--card-spacing:--spacing(5)]")
            .attrs({ role: "region", "aria-labelledby": "weather-heading" })
            .children(
                h.div
                    .class(`${CARD_HEADER} grid-cols-[1fr_auto] gap-0`)
                    .children(
                        h.h2
                            .id("weather-heading")
                            .class("text-caption text-muted-foreground")
                            .children("Weather in Dallas"),
                        h.div.class("text-muted-foreground").children(Icon(h, SunCloud02Icon, 20)),
                    ),
                h.div.class(`${CARD_CONTENT} flex items-center gap-3`).children(
                    h.p
                        .class("shrink-0 text-display font-semibold whitespace-nowrap")
                        .attr("aria-live", "polite")
                        .children(
                            Option.match(reading, {
                                onNone: () => "—°",
                                onSome: ({ temperature, unit }) =>
                                    `${Math.round(temperature)}${unit}`,
                            }),
                        ),
                    status !== null &&
                        h.p.class("min-w-0 text-caption text-muted-foreground").children(status),
                ),
            );
    },
});

/** The current temperature in Dallas, refreshed every 15 minutes. */
export const WeatherWidget = WeatherWidgetNoDeps.pipe(Component.provide(GetWeather.layer));
