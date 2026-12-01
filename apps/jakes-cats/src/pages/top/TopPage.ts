import { ACTION } from "#components/Classes";
import { SiteHead } from "#components/SiteHead";
import { photoPagePath, type LeaderboardEntry, type LeaderboardPayload } from "#domain/Contracts";
import type { CatsApiFailure } from "#domain/ApiFailure";
import { Hearts, showPhoto } from "#domain/Heart";
import { PageStatus, settledStatus } from "#domain/PageStatus";
import { GetLeaderboard } from "#queries/GetLeaderboard";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { CatsApi } from "../../photos/services/CatsApi.ts";

export const TopPageMessage = UiSchema.TaggedEnum({
    LoadedLeaderboard: { status: PageStatus },
    ClickedRetry: {},
});

export type TopPageMessage = typeof TopPageMessage.Type;

export const TopPageEvents = UiSchema.TaggedEnum({
    /** The leaderboard loaded or failed to; the page shows what it will show. */
    Loaded: { status: PageStatus },
    /** The visitor asked for the leaderboard again. */
    Retried: {},
});

export const TopPageProps = Schema.Struct({
    /** The navigation that shows this page; each one loads the leaderboard again. */
    visit: Schema.Finite,
    /** The visitor's hearts, which a leaderboard fetched before they were stored doesn't count. */
    hearts: Hearts,
});

export type TopPageProps = typeof TopPageProps.Type;

/** Fetches the visit's leaderboard again. */
export const ReloadLeaderboard = Command.make(
    "leaderboard/ReloadLeaderboard",
    { args: { visit: Schema.Finite } },
    ({ visit }) => GetLeaderboard.invalidate({ visit }).pipe(Effect.as(Component.noop)),
);

type LeaderboardResult = AsyncResult.AsyncResult<LeaderboardPayload, CatsApiFailure>;

const isLoading = (result: LeaderboardResult) => AsyncResult.isInitial(result) || result.waiting;

const LeaderboardRow = <M>(h: Html.H<M>, entry: LeaderboardEntry, hearts: Hearts) =>
    Option.match(photoPagePath(entry.photo.key), {
        onNone: () => null,
        onSome: (path) =>
            h.li.key(entry.photo.key).children(
                h.a
                    .attrs({
                        href: path,
                        class: "border-line bg-card hover:border-pass focus-visible:ring-ink flex items-center gap-3 rounded-2xl border p-3 transition-colors focus-visible:ring-2 focus-visible:outline-hidden",
                    })
                    .children(
                        h.span
                            .class(
                                "text-pass w-6 shrink-0 text-right text-sm font-semibold tabular-nums",
                            )
                            .children(String(entry.rank)),
                        h.img.attrs({
                            src: entry.photo.url,
                            alt: "A cat",
                            width: "96",
                            height: "96",
                            loading: "lazy",
                            decoding: "async",
                            class: "size-24 shrink-0 rounded-xl object-cover",
                        }),
                        h.span
                            .class("text-ink text-sm font-semibold tabular-nums")
                            .children(`♥ ${showPhoto(entry.photo, hearts).likes}`),
                    ),
            ),
    });

/** The server's ranking, in its order, at the counts the visitor's own hearts reached. */
const Leaderboard = <M>(h: Html.H<M>, entries: ReadonlyArray<LeaderboardEntry>, hearts: Hearts) =>
    entries.length === 0
        ? h.p
              .class("text-pass text-sm")
              .children(
                  "No hearts yet — ",
                  h.a
                      .attrs({ href: "/", class: "text-ink underline underline-offset-4" })
                      .children("go swipe"),
                  ".",
              )
        : h.ol
              .class("flex flex-col gap-2")
              .children(entries.map((entry) => LeaderboardRow(h, entry, hearts)));

export const TopPageNoDeps = Html.component({
    name: "TopPage",
    props: TopPageProps,
    model: Schema.Struct({}),
    message: TopPageMessage,
    events: TopPageEvents,
    queries: {
        leaderboard: {
            query: GetLeaderboard,
            args: ({ props }) => ({ visit: props.visit }),
            onChange: (result) =>
                isLoading(result)
                    ? undefined
                    : TopPageMessage.LoadedLeaderboard({ status: settledStatus(result) }),
        },
    },
    // Each navigation loads the leaderboard again, so history keeps nothing of this one.
    restore: false,
}).make({
    init: () => ({}),
    update: {
        LoadedLeaderboard: ($, { status }) => $.emit(TopPageEvents.Loaded({ status })),
        ClickedRetry: ($) =>
            $.run(ReloadLeaderboard.make({ visit: $.props.visit })).emit(TopPageEvents.Retried()),
    },
    head: () => SiteHead("Top cats · Jake's Cats", Option.none()),
    view: (h) => {
        const result = h.queries.leaderboard;

        return h.main
            .class("mx-auto flex w-full max-w-lg flex-1 flex-col gap-4 px-4 py-6")
            .children(
                h.h1
                    .class("font-display text-ink text-2xl font-bold tracking-tight")
                    .children("Top cats"),
                isLoading(result)
                    ? h.p.class("text-pass text-sm").children("Counting hearts…")
                    : AsyncResult.isSuccess(result)
                      ? Leaderboard(h, result.value.entries, h.props.hearts)
                      : h.div
                            .class("flex flex-col gap-4")
                            .children(
                                h.p
                                    .class("text-pass text-sm")
                                    .children("The leaderboard is napping. Try again in a moment."),
                                h.button
                                    .attrs({ type: "button", class: ACTION })
                                    .on("click", TopPageMessage.ClickedRetry())
                                    .children("Try again"),
                            ),
            );
    },
});

export const TopPage = TopPageNoDeps.pipe(
    Component.provide(GetLeaderboard.layer.pipe(Layer.provide(CatsApi.layer))),
);
