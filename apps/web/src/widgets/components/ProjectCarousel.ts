import type { Weather } from "@artisann-port/presence/api";
import type { GithubSnapshot } from "@artisann-port/presence/github-schema";
import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import {
    Album01Icon,
    ArrowUpRight01Icon,
    ChevronLeftIcon,
    ChevronRightIcon,
    ImageNotFound01Icon,
    MusicNote02Icon,
    SunCloud02Icon,
} from "@hugeicons-pro/core-solid-rounded";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import type { ApiError } from "../lib/api-client.ts";
import { INITIAL_PRESENCE, type PresenceState } from "../lib/presence-client.ts";
import { projectImageSource } from "../lib/project-image.ts";
import { PortfolioMessage, type PortfolioModel, type ProjectKind } from "./portfolio-state.ts";
import { Card, CARD_CONTENT, CARD_HEADER, Icon, ICON_BUTTON } from "./ui.ts";

type PortfolioH = Html.H<PortfolioMessage>;

/** Built once: formatters are expensive and views run on every render. */
const CALENDAR_DATE = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
});
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The last value a query fetched, kept through a failed refresh. */
const latestOf = <A, E>(result: AsyncResult.AsyncResult<A, E>): A | null =>
    AsyncResult.isSuccess(result)
        ? result.value
        : AsyncResult.isFailure(result) && result.previousSuccess._tag === "Some"
          ? result.previousSuccess.value.value
          : null;

/** The presence the widgets show: the stream's state, or a failed one if the stream died. */
export const presenceOf = (result: AsyncResult.AsyncResult<PresenceState>): PresenceState =>
    AsyncResult.isSuccess(result)
        ? result.value
        : AsyncResult.isFailure(result)
          ? { snapshot: latestOf(result)?.snapshot ?? null, settled: true, failed: true }
          : INITIAL_PRESENCE;

/**
 * Settles a project preview's loaded or failed state, including an image that finished before
 * the page hydrated.
 */
export const AdoptImage = Mount.make(
    "AdoptImage",
    { args: { src: Schema.String } },
    (image: HTMLImageElement, { src }) =>
        Effect.callback<PortfolioMessage>((resume) => {
            const complete = () =>
                resume(
                    Effect.succeed(
                        PortfolioMessage.CompletedAdoptImage({
                            src,
                            failed: image.naturalWidth === 0,
                        }),
                    ),
                );
            if (image.complete) {
                complete();
                return;
            }
            image.addEventListener("load", complete, { once: true });
            image.addEventListener("error", complete, { once: true });
            return Effect.sync(() => {
                image.removeEventListener("load", complete);
                image.removeEventListener("error", complete);
            });
        }),
);

export const ProjectCarousel = (h: PortfolioH, model: PortfolioModel, kind: ProjectKind) => {
    const projects = model.content[kind];
    const selectedId = kind === "apps" ? model.appId : model.openSourceId;
    const index = Math.max(
        0,
        projects.findIndex((project) => project.id === selectedId),
    );
    const project = projects[index];
    if (project === undefined)
        return h.div
            .class(CARD_CONTENT)
            .children(
                h.p
                    .class("text-caption text-muted-foreground")
                    .children(kind === "apps" ? "Nothing deployed yet." : "Nothing here yet."),
            );
    const url = new URL(project.url);
    const src = projectImageSource(project);
    const failed = src === null || model.failedImages.includes(src);
    const loading = src !== null && !model.loadedImages.includes(src);
    const placeholder = h.div
        .class(
            "absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl text-muted-foreground",
        )
        .attr("role", "status")
        .children(
            Icon(h, failed ? ImageNotFound01Icon : Album01Icon, 28),
            h.p
                .class("text-image-caption text-muted-foreground")
                .children(
                    failed
                        ? `Preview unavailable · Visit ${project.name}`
                        : kind === "apps"
                          ? "Website OG image"
                          : "GitHub OG image",
                ),
        );
    const path = url.pathname.replace(/^\/+|\/+$/gu, "");
    const label =
        url.hostname === "github.com" && path.length > 0
            ? path
            : url.hostname.replace(/^www\./u, "");
    const slideFrom = `${(kind === "apps" ? model.appDirection : model.openSourceDirection) * 20}px`;
    return h.div.class(`${CARD_CONTENT} flex min-h-0 flex-col gap-3 lg:flex-1`).children(
        h.div.class("relative min-w-0 overflow-hidden").children(
            h.a
                .key(`${kind}-${project.id}-preview`)
                .attrs({ href: project.url, "aria-label": `Visit ${project.name}` })
                .class(
                    "portfolio-slide relative block aspect-[1200/630] w-full overflow-hidden rounded-xl bg-muted",
                )
                .style({ "--slide-from": slideFrom })
                .children(
                    src === null || failed
                        ? placeholder
                        : h.img
                              // A new source is a new element, so AdoptImage settles it too.
                              .key(src)
                              .attrs({
                                  src,
                                  alt: `${project.name} Open Graph preview`,
                                  width: "1200",
                                  height: "630",
                                  loading: "lazy",
                                  decoding: "async",
                              })
                              .class(
                                  "size-full object-cover transition-opacity duration-200 ease-out",
                                  loading && "opacity-0",
                              )
                              .onMount(AdoptImage({ src })),
                    !failed && loading && placeholder,
                ),
        ),
        h.div
            .class("flex h-11 items-center justify-between gap-3 lg:h-9")
            .attrs({
                role: "group",
                "aria-label": kind === "apps" ? "Deployed apps carousel" : "Open source carousel",
            })
            .children(
                h.span
                    .class("flex items-center gap-1.5")
                    .attr("aria-hidden", "true")
                    .children(
                        projects.map((_, position) =>
                            h.span.class(
                                `h-1.25 rounded-full transition-[width] duration-200 ease-out ${position === index ? "w-4.5 bg-foreground" : "w-1.25 bg-muted-foreground/40"}`,
                            ),
                        ),
                    ),
                h.span.class("flex items-center gap-3").children(
                    h.button
                        .attr("type", "button")
                        .class(ICON_BUTTON)
                        .disabled(projects.length < 2)
                        .attr("aria-label", "Previous project")
                        .on("click", PortfolioMessage.ClickedPreviousProject({ kind }))
                        .children(Icon(h, ChevronLeftIcon)),
                    h.button
                        .attr("type", "button")
                        .class(ICON_BUTTON)
                        .disabled(projects.length < 2)
                        .attr("aria-label", "Next project")
                        .on("click", PortfolioMessage.ClickedNextProject({ kind }))
                        .children(Icon(h, ChevronRightIcon)),
                ),
            ),
        h.div
            .class("relative min-w-0 overflow-hidden")
            .attr("aria-live", "polite")
            .children(
                h.div
                    .key(`${kind}-${project.id}-description`)
                    .class("portfolio-slide flex min-w-0 flex-col gap-2")
                    .style({ "--slide-from": slideFrom })
                    .children(
                        h.div
                            .class("flex flex-col gap-1")
                            .children(
                                h.h3.class("text-project font-semibold").children(project.name),
                                h.p
                                    .class("text-label text-muted-foreground")
                                    .children(project.description),
                            ),
                        h.a
                            .attr("href", project.url)
                            .class(
                                "flex h-11 items-center text-caption font-medium text-primary lg:h-auto",
                            )
                            .children(label, Icon(h, ArrowUpRight01Icon, 12, "ml-1")),
                    ),
            ),
    );
};

export const MusicWidget = (
    h: PortfolioH,
    presence: PresenceState,
    failedImages: ReadonlyArray<string>,
) => {
    const { snapshot, failed, settled } = presence;
    const song = snapshot?.song ?? null;
    const retained =
        song !== null && (failed || snapshot?.stale || snapshot?.playback === "last-played");
    const artwork = song?.artworkUrl ?? null;
    const heading =
        song === null
            ? "Listening"
            : retained
              ? "Last played"
              : snapshot?.playback === "paused"
                ? "Paused"
                : "Listening";
    let title =
        song?.title ??
        (!settled ? "Checking playback" : failed ? "Playback unavailable" : "Between songs");
    if (song !== null) {
        const segments = [...GRAPHEMES.segment(title)];
        if (segments.length > 40)
            title = `${segments
                .slice(0, 40)
                .map((part) => part.segment)
                .join("")
                .trimEnd()}…`;
    }
    return Card(
        h,
        "@container/music min-h-[135px] justify-center py-3 [--card-spacing:--spacing(5)]",
    )
        .attrs({ role: "region", "aria-labelledby": "music-heading" })
        .children(
            h.div
                .class(
                    `${CARD_CONTENT} flex flex-col items-start gap-3 @xs/music:flex-row @xs/music:items-center @xs/music:gap-4`,
                )
                .children(
                    artwork !== null && !failedImages.includes(artwork)
                        ? h.img
                              .attrs({
                                  src: artwork,
                                  alt: `Album art for ${song?.title} by ${song?.artist}`,
                                  width: "72",
                                  height: "72",
                                  loading: "lazy",
                                  decoding: "async",
                                  draggable: "false",
                              })
                              .on("error", PortfolioMessage.FailedArtwork({ src: artwork }))
                              .class(
                                  "size-18 flex-none rounded-xl bg-muted object-cover",
                                  retained && "opacity-70",
                              )
                        : h.div
                              .class(
                                  "flex size-18 flex-none items-center justify-center rounded-xl border border-dashed border-border text-muted-foreground",
                                  retained && "opacity-70",
                              )
                              .children(Icon(h, MusicNote02Icon, 28)),
                    h.div.class("flex w-full min-w-0 flex-1 flex-col gap-0").children(
                        h.h2
                            .id("music-heading")
                            .class("text-caption text-muted-foreground")
                            .children(heading),
                        h.div.class("flex flex-col gap-0.5").children(
                            h.p
                                .class("text-[1.125rem]/[1.4625rem] font-semibold break-words")
                                .attr("title", song?.title ?? title)
                                .children(title),
                            song !== null &&
                                h.p
                                    .class("text-caption break-words text-muted-foreground")
                                    .children(song.artist),
                        ),
                        h.a
                            .attrs({
                                href: song?.url ?? "https://music.youtube.com/",
                                "aria-label":
                                    song === null
                                        ? "Open YouTube Music"
                                        : `Open ${song.title} in YouTube Music`,
                            })
                            .class(
                                "flex h-11 items-center gap-2 text-caption font-medium text-primary",
                            )
                            .children("YouTube Music", Icon(h, ArrowUpRight01Icon, 16)),
                    ),
                ),
        );
};

const STATUS_LABELS = { online: "Online", idle: "Idle", dnd: "Do not disturb", offline: "Offline" };
const STATUS_DOTS = {
    online: "bg-foreground",
    idle: "bg-muted-foreground",
    dnd: "bg-destructive",
    offline: "bg-muted-foreground",
};

export const StatusWidget = (h: PortfolioH, presence: PresenceState) => {
    const { snapshot, failed, settled } = presence;
    const status = snapshot === null || failed || snapshot.stale ? null : snapshot.status;
    const label =
        status !== null ? STATUS_LABELS[status] : !settled ? "Connecting" : "Status unavailable";
    const dot = status === null ? "bg-muted-foreground/40" : STATUS_DOTS[status];
    return Card(h, "h-full gap-3 [--card-spacing:--spacing(5)]")
        .attrs({ role: "region", "aria-labelledby": "status-heading" })
        .children(
            h.div
                .class(`${CARD_HEADER} gap-0`)
                .children(
                    h.h2
                        .id("status-heading")
                        .class("text-caption text-muted-foreground")
                        .children("Status"),
                ),
            h.div.class(`${CARD_CONTENT} flex flex-1 flex-col justify-center gap-3`).children(
                h.p
                    .class("flex items-center gap-2.5 text-subheading font-semibold")
                    .attr("aria-live", "polite")
                    .children(
                        h.span
                            .class(`size-2 shrink-0 rounded-full ${dot}`)
                            .attr("aria-hidden", "true"),
                        label,
                    ),
            ),
        );
};

export const WeatherWidget = (
    h: PortfolioH,
    result: AsyncResult.AsyncResult<Weather, ApiError>,
) => {
    const reading = latestOf(result);
    const status =
        reading === null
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
                        reading === null
                            ? "—°"
                            : `${Math.round(reading.temperature)}${reading.unit}`,
                    ),
                status !== null &&
                    h.p.class("min-w-0 text-caption text-muted-foreground").children(status),
            ),
        );
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LEVEL_COLORS = {
    NONE: "bg-muted",
    FIRST_QUARTILE: "bg-foreground/20",
    SECOND_QUARTILE: "bg-foreground/40",
    THIRD_QUARTILE: "bg-foreground/65",
    FOURTH_QUARTILE: "bg-foreground",
};
const CELL = "h-2.25 rounded-[2px] lg:h-3.5 lg:rounded-full";

/** Builds a year of calendar cells; render it with `h.lazy` so it rebuilds only on a new result. */
export const GithubWidget = (
    h: PortfolioH,
    result: AsyncResult.AsyncResult<GithubSnapshot, ApiError>,
    year: number,
) => {
    const snapshot = latestOf(result);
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
                    h.span.class("shrink-0 tabular-nums").children(String(snapshot?.year ?? year)),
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
                                    snapshot === null ? (index === 0 ? 27 : 26) : half.length,
                                ),
                            })
                            .children(
                                snapshot === null
                                    ? Array.from({ length: index === 0 ? 27 : 26 }, () =>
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
};
