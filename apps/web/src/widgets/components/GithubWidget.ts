import { Card } from "#components/Card";
import { CARD_CONTENT } from "#components/Classes";
import { latestValue } from "#domain/LatestResult";
import { GetGithubActivity } from "#queries/GetGithubActivity";
import { Component } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";

/** Built once: formatters are expensive and views run on every render. */
const CALENDAR_DATE = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const LEVEL_COLORS = {
    NONE: "bg-muted",
    FIRST_QUARTILE: "bg-foreground/20",
    SECOND_QUARTILE: "bg-foreground/40",
    THIRD_QUARTILE: "bg-foreground/65",
    FOURTH_QUARTILE: "bg-foreground",
};

const CELL = "h-2.25 rounded-[2px] lg:h-3.5 lg:rounded-full";

const WEEKS_IN_FIRST_HALF = 27;

const WEEKS_IN_SECOND_HALF = 26;

export const GithubWidgetProps = Schema.Struct({
    /** The year shown until GitHub's snapshot names its own. */
    year: Schema.Finite,
});

export type GithubWidgetProps = typeof GithubWidgetProps.Type;

export const GithubWidgetNoDeps = Html.component({
    name: "GithubWidget",
    props: GithubWidgetProps,
    model: Schema.Struct({}),
    message: Schema.Never,
    queries: { github: { query: GetGithubActivity, args: () => ({}) } },
}).make({
    init: () => ({}),
    update: {},
    view: (h) => {
        const result = h.queries.github;
        const snapshot = Option.getOrNull(latestValue(result));
        const failed = AsyncResult.isFailure(result);
        const weeks = snapshot?.calendar.weeks ?? [];

        const july =
            snapshot === null
                ? -1
                : weeks.findIndex((week) => week.firstDay >= `${snapshot.year}-07-01`);

        const halves = july === -1 ? [weeks, []] : [weeks.slice(0, july), weeks.slice(july)];
        const today = snapshot?.updatedAt.slice(0, 10) ?? "";

        const monthRow = (months: ReadonlyArray<string>, className: string) =>
            h.div
                .class("flex justify-between text-caption text-muted-foreground", className)
                .children(months.map((month) => h.span.children(month)));

        const total = snapshot?.calendar.totalContributions.toLocaleString("en-US");

        const placeholderWeeks = (half: number) =>
            half === 0 ? WEEKS_IN_FIRST_HALF : WEEKS_IN_SECOND_HALF;

        return Card(h, "gap-4")
            .attrs({ role: "region", "aria-label": "GitHub activity" })
            .children(
                h.div
                    .class(
                        `${CARD_CONTENT} flex items-center justify-between gap-4 text-caption text-muted-foreground`,
                    )
                    .children(
                        h.a
                            .attr("href", "https://github.com/ImArtisann")
                            .class("flex h-11 min-w-0 items-center lg:h-auto")
                            .children("ImArtisann on GitHub"),
                        h.span
                            .class("shrink-0 tabular-nums")
                            .children(String(snapshot?.year ?? h.props.year)),
                    ),
                h.div
                    .class(`${CARD_CONTENT} hidden lg:block`)
                    .attr("aria-hidden", "true")
                    .children(monthRow(MONTHS, "")),
                h.div
                    .class(
                        `${CARD_CONTENT} flex flex-col gap-4 lg:flex-row lg:gap-1 lg:pr-[calc(var(--card-spacing)+2px)]`,
                    )
                    .attr("aria-hidden", "true")
                    .children(
                        halves.flatMap((half, index) => [
                            monthRow(MONTHS.slice(index * 6, index * 6 + 6), "lg:hidden"),
                            h.div
                                .class("flex min-w-0 gap-0.75 lg:flex-[var(--weeks)_1_0%] lg:gap-1")
                                .style({
                                    "--weeks": String(
                                        snapshot === null ? placeholderWeeks(index) : half.length,
                                    ),
                                })
                                .children(
                                    snapshot === null
                                        ? Array.from({ length: placeholderWeeks(index) }, () =>
                                              h.div
                                                  .class("flex min-w-0 flex-1 flex-col gap-0.75")
                                                  .children(
                                                      Array.from({ length: 7 }, () =>
                                                          h.span.class(`${CELL} bg-muted`),
                                                      ),
                                                  ),
                                          )
                                        : half.map((week) =>
                                              h.div
                                                  .class("flex min-w-0 flex-1 flex-col gap-0.75")
                                                  .children(
                                                      Array.from({ length: 7 }, (_, weekday) => {
                                                          const day = week.contributionDays.find(
                                                              (candidate) =>
                                                                  candidate.weekday === weekday,
                                                          );

                                                          if (day === undefined)
                                                              return h.span.class(CELL);
                                                          const future = day.date > today;

                                                          const date = CALENDAR_DATE.format(
                                                              new Date(`${day.date}T12:00:00Z`),
                                                          );

                                                          return h.span
                                                              .class(
                                                                  `${CELL} ${future ? "bg-muted/40" : LEVEL_COLORS[day.contributionLevel]}`,
                                                              )
                                                              .attr(
                                                                  "title",
                                                                  future
                                                                      ? `${date}: upcoming`
                                                                      : `${date}: ${day.contributionCount} contributions`,
                                                              );
                                                      }),
                                                  ),
                                          ),
                                ),
                        ]),
                    ),
                h.div.class(CARD_CONTENT).children(
                    h.p
                        .class("text-caption text-muted-foreground")
                        .attr("role", "status")
                        .children(
                            snapshot === null
                                ? failed
                                    ? "GitHub activity is temporarily unavailable."
                                    : "Awaiting GitHub data"
                                : `${total} contributions in ${snapshot.year}${failed || snapshot.stale ? " · Last saved activity" : ""}`,
                        ),
                    snapshot !== null &&
                        h.p
                            .class("sr-only")
                            .children(
                                `${total} GitHub contributions in ${snapshot.year}. Each square is one day, shaded from less to more contributions. Daily details are available on the linked GitHub profile.`,
                            ),
                ),
            );
    },
});

/** A year of GitHub contributions, refreshed every 15 minutes. */
export const GithubWidget = GithubWidgetNoDeps.pipe(Component.provide(GetGithubActivity.layer));
