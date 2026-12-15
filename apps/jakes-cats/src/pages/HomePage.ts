import { Announcement } from "#components/Announcement";
import { MAIN } from "#components/Classes";
import { HeartButton } from "#components/HeartButton";
import { Panel } from "#components/Panel";
import { SiteHead } from "#components/SiteHead";
import type { CatsApiFailure } from "#domain/ApiFailure";
import { CatPhotoKey, DeckPhoto, type DeckPayload } from "#domain/Contracts";
import { Hearts, showPhoto } from "#domain/Heart";
import { PageStatus, settledStatus } from "#domain/PageStatus";
import { GetDeck } from "#queries/GetDeck";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Deck } from "../deck/components/Deck.ts";
import { exitCard } from "../deck/gestures.ts";
import { SwipeDirection } from "../deck/swipe.ts";
import { PhotoCountsFeed } from "../photos/services/PhotoCountsFeed.ts";

export const HomePageMessage = UiSchema.TaggedEnum({
    LoadedDeck: { status: PageStatus },
    ClickedRetry: {},
    /** The skip and heart buttons, a drag and the arrow keys all ask for a swipe. */
    RequestedSwipe: { direction: SwipeDirection },
    CompletedExitCard: { direction: SwipeDirection, turn: Schema.Finite },
    ChangedPhotoCount: { key: CatPhotoKey, likes: Schema.Finite },
    FailedImage: { key: CatPhotoKey },
});

export type HomePageMessage = typeof HomePageMessage.Type;

export const HomePageEvents = UiSchema.TaggedEnum({
    /** The deck loaded or failed to; the page shows what it will show. */
    Loaded: { status: PageStatus },
    /** The visitor asked for the deck again. */
    Retried: {},
    /** A right swipe asks to heart the card it took off the deck. */
    RequestedHeart: { photo: DeckPhoto },
    /** The server reported a count for the card on top. */
    Counted: { key: CatPhotoKey, likes: Schema.Finite },
});

export const HomePageProps = Schema.Struct({
    /** The navigation that shows this page; each one shows a new deck. */
    visit: Schema.Finite,
    hearts: Hearts,
    announcement: Schema.String,
});

export type HomePageProps = typeof HomePageProps.Type;

export const HomePageModel = Schema.Struct({
    /** How many cards the visitor took off the deck; the deck repeats. */
    index: Schema.Finite,
    /** Whether the card on top is leaving the deck. */
    busy: Schema.Boolean,
    failedImages: Schema.Array(CatPhotoKey),
});

export type HomePageModel = typeof HomePageModel.Type;

/** Animates the card on top off the deck. */
export class ExitCard extends Command.Service<ExitCard>()("deck/ExitCard", {
    args: { direction: SwipeDirection, turn: Schema.Finite },
    success: HomePageMessage,
}) {
    static readonly layer = this.toLayer((swipe) =>
        exitCard(swipe.direction).pipe(Effect.as(HomePageMessage.CompletedExitCard(swipe))),
    );
}

/** Fetches the visit's deck again. */
export const ReloadDeck = Command.make(
    "deck/ReloadDeck",
    { args: { visit: Schema.Finite } },
    ({ visit }) => GetDeck.invalidate({ visit }).pipe(Effect.as(Component.noop)),
);

type DeckResult = AsyncResult.AsyncResult<DeckPayload, CatsApiFailure>;

/** The deck's photos once it loaded. */
const photosOf = (deck: DeckResult) =>
    AsyncResult.isSuccess(deck) ? Option.some(deck.value.photos) : Option.none();

/** The card on top of the deck, as the visitor sees it. */
const cardAt = (
    photos: ReadonlyArray<DeckPhoto>,
    index: number,
    hearts: Hearts,
): Option.Option<DeckPhoto> =>
    Option.map(Option.fromNullishOr(photos[index % photos.length]), (photo) =>
        showPhoto(photo, hearts),
    );

const currentCard = (deck: DeckResult, index: number, hearts: Hearts) =>
    Option.flatMap(photosOf(deck), (photos) => cardAt(photos, index, hearts));

const isLoading = (deck: DeckResult) => AsyncResult.isInitial(deck) || deck.waiting;

const SkipButton = <M>(h: Html.H<M>, press: M) =>
    h.button
        .attrs({
            type: "button",
            "aria-label": "Skip this cat",
            class: "cat-action border-line bg-card text-pass hover:border-pass focus-visible:ring-ink focus-visible:ring-offset-cream flex size-14 items-center justify-center rounded-full border shadow-sm transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden",
        })
        .on("click", press)
        .children(
            h.svg
                .attrs({
                    viewBox: "0 0 24 24",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "2.4",
                    "stroke-linecap": "round",
                    "stroke-linejoin": "round",
                    "aria-hidden": "true",
                    class: "size-6",
                })
                .children(h.path.attr("d", "M5 6l6 6-6 6"), h.path.attr("d", "M13 6l6 6-6 6")),
        );

const HomePageDef = Html.component({
    name: "HomePage",
    props: HomePageProps,
    model: HomePageModel,
    message: HomePageMessage,
    events: HomePageEvents,
    queries: {
        deck: {
            query: GetDeck,
            args: ({ props }) => ({ visit: props.visit }),
            onChange: (deck) =>
                isLoading(deck)
                    ? undefined
                    : HomePageMessage.LoadedDeck({ status: settledStatus(deck) }),
        },
    },
    // Each navigation fetches a new deck, so history keeps nothing of this one.
    restore: false,
});

export const HomePageNoDeps = HomePageDef.make({
    init: () => ({ index: 0, busy: false, failedImages: [] }),
    update: {
        LoadedDeck: ($, { status }) => $.emit(HomePageEvents.Loaded({ status })),
        ClickedRetry: ($) =>
            $.run(ReloadDeck.make({ visit: $.props.visit })).emit(HomePageEvents.Retried()),
        RequestedSwipe: ($, { direction }) =>
            $.model.busy ||
            Option.isNone(currentCard($.queries.deck, $.model.index, $.props.hearts))
                ? $.model
                : $.evolve({ busy: true }).run(ExitCard.make({ direction, turn: $.model.index })),
        CompletedExitCard: ($, { direction, turn }) => {
            if (!$.model.busy || turn !== $.model.index) return $.model;

            const card = currentCard($.queries.deck, $.model.index, $.props.hearts);
            const next = $.evolve({ busy: false, index: (index) => index + 1 });

            return Option.match(
                Option.filter(card, (photo) => direction === "right" && !photo.hearted),
                {
                    onNone: () => (Option.isNone(card) ? $.evolve({ busy: false }) : next),
                    onSome: (photo) => next.emit(HomePageEvents.RequestedHeart({ photo })),
                },
            );
        },
        ChangedPhotoCount: ($, { key, likes }) => $.emit(HomePageEvents.Counted({ key, likes })),
        FailedImage: ($, { key }) => $.evolve({ failedImages: (keys) => [...keys, key] }),
    },
    subscriptions: ({ model, props, queries }) => [
        Option.match(currentCard(queries.deck, model.index, props.hearts), {
            onNone: () => null,
            onSome: ({ key }) =>
                Subscription.make("counts", key, (watched) =>
                    Stream.unwrap(PhotoCountsFeed.useSync((feed) => feed.watch(watched))).pipe(
                        Stream.map((likes) =>
                            HomePageMessage.ChangedPhotoCount({ key: watched, likes }),
                        ),
                        // A failed watch leaves the shown count as it is, once its cause is logged.
                        Stream.catchCause((cause) =>
                            Stream.fromEffectDrain(
                                Effect.logWarning("The deck's count watch stopped", cause),
                            ),
                        ),
                    ),
                ),
        }),
    ],
    head: () => SiteHead("Jake's Cats", Option.none()),
    view: (h, model) => {
        const deck = h.queries.deck;
        const card = currentCard(deck, model.index, h.props.hearts);

        return h.main.class(`${MAIN} min-h-0`).children(
            h.section
                .attrs({
                    "aria-label": "Cat photo deck",
                    class: "flex items-start justify-center pt-2",
                })
                .children(
                    isLoading(deck)
                        ? h.div.attrs({
                              "aria-hidden": "true",
                              class: "border-line bg-card animate-pulse motion-reduce:animate-none relative aspect-4/5 max-h-full w-full max-w-md rounded-3xl border",
                          })
                        : Option.match(photosOf(deck), {
                              onNone: () =>
                                  Panel(
                                      h,
                                      "Cats are napping",
                                      "Try again in a moment.",
                                      Option.some(HomePageMessage.ClickedRetry()),
                                  ),
                              onSome: (photos) =>
                                  Option.match(card, {
                                      onNone: () =>
                                          Panel(
                                              h,
                                              "No cats yet.",
                                              "Jake is on it. Check back soon.",
                                              Option.none(),
                                          ),
                                      onSome: (photo) =>
                                          Deck(
                                              h,
                                              {
                                                  photo,
                                                  next:
                                                      photos.length < 2
                                                          ? Option.none()
                                                          : cardAt(
                                                                photos,
                                                                model.index + 1,
                                                                h.props.hearts,
                                                            ),
                                                  turn: model.index,
                                                  failedImages: model.failedImages,
                                              },
                                              {
                                                  failedImage: (key) =>
                                                      HomePageMessage.FailedImage({ key }),
                                                  swiped: (direction) =>
                                                      HomePageMessage.RequestedSwipe({ direction }),
                                              },
                                          ),
                                  }),
                          }),
                ),
            h.div.class("flex h-16 shrink-0 items-center justify-center").children(
                Option.match(card, {
                    onNone: () => null,
                    onSome: (photo) =>
                        h.div
                            .class("flex items-center justify-center gap-6")
                            .children(
                                SkipButton(
                                    h,
                                    HomePageMessage.RequestedSwipe({ direction: "left" }),
                                ),
                                HeartButton(
                                    h,
                                    photo,
                                    HomePageMessage.RequestedSwipe({ direction: "right" }),
                                ),
                            ),
                }),
            ),
            Announcement(h, h.props.announcement),
        );
    },
});

export const HomePage = HomePageNoDeps.pipe(Component.provide([GetDeck.layer, ExitCard.layer]));
