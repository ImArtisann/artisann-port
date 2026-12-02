import { Glyph } from "#components/Icon";
import { deckOf, positionOf, type PhotoDeck } from "#domain/PhotoDeck";
import { ListPhotos } from "#queries/ListPhotos";
import type { Photo, PhotoTag } from "@artisann-port/presence/photos";
import { ImageNotFound01Icon, ImagesIcon } from "@hugeicons-pro/core-solid-rounded";
import { Component, Mount, Subscription, UiStruct } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Array as Arr, Effect, Option, Random, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ApiError } from "../../lib/api-client.ts";
import { TrackSwipe, TrackVisibility } from "../gestures.ts";
import {
    beginExit,
    centered,
    type Direction,
    GalleryMessage,
    GalleryModel,
    type GalleryPlacement,
    GalleryProps,
    gestureOf,
    Motion,
    reconcile,
    rotating,
    settleEnvironment,
    springFrame,
    traitsOf,
} from "../model.ts";

/** What each placement shows: its photos' tag, the subject its labels name, its empty text. */
const PLACEMENTS: Record<
    GalleryPlacement,
    { readonly tag: PhotoTag; readonly subject: string; readonly emptyText: string }
> = {
    "life-desktop": { tag: "life", subject: "Life", emptyText: "A few moments from my life" },
    "life-mobile": { tag: "life", subject: "Life", emptyText: "A few moments from my life" },
    cats: { tag: "cats", subject: "Cat", emptyText: "Cat photos go here" },
};

const GalleryDef = Html.component({
    name: "Gallery",
    props: GalleryProps,
    model: GalleryModel,
    message: GalleryMessage,
    queries: {
        photos: {
            query: ListPhotos,
            args: ({ props }) => ({ tag: PLACEMENTS[props.placement].tag }),
            onChange: (result) =>
                AsyncResult.isSuccess(result)
                    ? GalleryMessage.ReceivedPhotos({ keys: result.value.map(({ key }) => key) })
                    : undefined,
        },
    },
    // Hover, focus, visibility and a gesture in flight are only true of the page that left.
    restore: (model) =>
        UiStruct.evolve(centered(model), { visible: false, hovered: false, focused: false }),
});

/** The latest photos' deck, kept through a failed refresh as the previous gallery kept it. */
const deckFor = (
    model: GalleryModel,
    result: AsyncResult.AsyncResult<readonly Photo[], ApiError>,
): PhotoDeck =>
    deckOf(
        model.order,
        AsyncResult.getOrElse(result, (): readonly Photo[] => []),
    );

const photoContent = GalleryDef.fragment((h, model: GalleryModel, photo: Photo, alt: string) =>
    model.failedKeys.includes(photo.key)
        ? h.div.class("flex flex-col items-center gap-2").children(
              Glyph(h, ImageNotFound01Icon).attrs({
                  viewBox: "0 0 24 24",
                  width: "28",
                  height: "28",
                  fill: "none",
                  "aria-hidden": "true",
              }),
              h.p.class("text-image-caption text-muted-foreground").children("Photo unavailable"),
          )
        : h.img
              .attrs({
                  src: photo.url,
                  alt,
                  loading: "lazy",
                  decoding: "async",
                  draggable: "false",
              })
              .on("error", GalleryMessage.FailedImage({ key: photo.key }))
              .class("size-full rounded-xl object-cover select-none"),
);

const cards = GalleryDef.fragment((h, model: GalleryModel, deck: PhotoDeck) => {
    const photos = deck.photos;
    const position = positionOf(deck, model.selectedKey);
    const { x, peek, gesture, exit } = traitsOf(model.motion);

    const canSwipe = photos.length > 1;
    const photoNoun = `${PLACEMENTS[h.props.placement].subject} photo`;

    // The top card follows the drag and tilts up to 15° at 200px; reduced motion keeps it flat.
    const tilt = model.reducedMotion ? 0 : Math.max(-15, Math.min(15, (x * 15) / 200));
    const topTransform = `translateX(${x}px) rotate(${tilt}deg)`;

    return h.div.class("relative size-full min-h-0 rounded-xl").children(
        ...Array.from({ length: Math.min(2, photos.length) }, (_, offset) => {
            const top = offset === 0;
            const index = (position + (top ? 0 : peek) + photos.length) % photos.length;
            const photo = photos[index];

            if (photo === undefined) return null;

            const swipeable = top && canSwipe;

            const card = h.div
                .key(photo.key)
                .attr("aria-hidden", top ? "false" : "true")
                .class(
                    `absolute inset-0 flex items-center justify-center overflow-hidden rounded-xl bg-muted${swipeable ? " cursor-grab touch-pan-y active:cursor-grabbing" : ""}${!top ? " pointer-events-none" : ""}`,
                )
                .style({
                    zIndex: String(3 - offset),
                    transform: top ? topTransform : "translateX(0px) rotate(0deg)",
                    willChange: swipeable ? "transform" : "auto",
                })
                .attr("data-gallery-top", top ? "" : undefined);

            const content = photoContent(
                h,
                model,
                photo,
                top ? `${photoNoun} ${index + 1} of ${photos.length}` : "",
            );

            return swipeable
                ? card
                      .onMount(
                          TrackSwipe({
                              ready:
                                  !model.shuffling && Option.isNone(gesture) && Option.isNone(exit),
                              pointerId: Option.map(gesture, ({ pointerId }) => pointerId),
                          }),
                      )
                      .children(content)
                : card.children(content);
        }),
    );
});

/** A touch pointer, which has no hover: its enter and leave never pause the rotation. */
const TouchPointer = Schema.Literal("touch");

/** Makes a div the keyboard- and pointer-aware carousel: arrows advance, hover and focus pause. */
const Carousel = <
    B extends Html.Element<GalleryMessage, unknown, Html.EventsOf<"div">, HTMLDivElement, "div">,
>(
    builder: B,
): B =>
    builder
        .on("pointerenter", ({ pointerType }) =>
            Schema.is(TouchPointer)(pointerType) ? undefined : GalleryMessage.EnteredCarousel(),
        )
        .on("pointerleave", ({ pointerType }) =>
            Schema.is(TouchPointer)(pointerType) ? undefined : GalleryMessage.LeftCarousel(),
        )
        .on("focus", GalleryMessage.FocusedCarousel())
        .on("blur", GalleryMessage.BlurredCarousel())
        .attrs({ tabindex: "0", "aria-keyshortcuts": "ArrowLeft ArrowRight" })
        .on(
            "keydown",
            ({ key }) =>
                key === "ArrowLeft" || key === "ArrowRight"
                    ? GalleryMessage.PressedArrow({ delta: key === "ArrowLeft" ? -1 : 1 })
                    : undefined,
            { preventDefault: true },
        );

const emptyClass =
    "flex w-full min-w-0 flex-col items-center justify-center rounded-xl bg-muted p-6 text-center text-caption text-muted-foreground";

const frameClass =
    "relative flex min-w-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-muted/40";

const trackVisibility = TrackVisibility().pipe(
    Mount.map((visible) => GalleryMessage.ChangedVisibility({ visible })),
);

const emptyMedia = GalleryDef.fragment((h, size: number) =>
    h.div
        .attrs({ "data-slot": "empty-icon", "data-variant": "default" })
        .class(
            "flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0 bg-transparent",
        )
        .children(
            Glyph(h, ImagesIcon).attrs({
                viewBox: "0 0 24 24",
                width: String(size),
                height: String(size),
                fill: "none",
                "aria-hidden": "true",
            }),
        ),
);

const emptyDescription = GalleryDef.fragment((h, unavailable: boolean) => {
    const placement = h.props.placement;
    const { subject, emptyText } = PLACEMENTS[placement];

    return h.div
        .attr("data-slot", "empty-description")
        .class(
            `text-caption text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary${placement === "life-desktop" ? " text-aside" : ""}`,
        )
        .children(unavailable ? `${subject} photos are temporarily unavailable.` : emptyText);
});

const liveStatus = GalleryDef.fragment(
    (h, model: GalleryModel, deck: PhotoDeck, unavailable: boolean) => {
        const cats = h.props.placement === "cats";
        const count = deck.photos.length;
        const position = positionOf(deck, model.selectedKey);
        const current = deck.photos[position];
        const alt = `${PLACEMENTS[h.props.placement].subject} photo ${position + 1} of ${count}`;
        const status = `${current === undefined ? "" : `${alt}. `}${unavailable ? "Photo updates are temporarily unavailable." : ""}`;

        return h.p
            .attrs({
                role: "status",
                // Automatic advances stay silent; arrow keys and swipes pause rotation and are announced.
                "aria-live": rotating(model, count) && !unavailable ? "off" : "polite",
            })
            .class(
                cats
                    ? "sr-only"
                    : `text-image-caption text-muted-foreground${unavailable ? "" : " sr-only"}`,
            )
            .children(status);
    },
);

const catsGallery = GalleryDef.fragment(
    (h, model: GalleryModel, deck: PhotoDeck, unavailable: boolean) => {
        const content =
            deck.photos.length === 0
                ? h.div
                      .attr("data-slot", "empty")
                      .class(`${emptyClass} aspect-4/5 min-h-0 flex-1 gap-3`)
                      .attr("role", unavailable ? "status" : undefined)
                      .children(emptyMedia(h, 32), emptyDescription(h, unavailable))
                : Carousel(
                      h.div
                          .attrs({
                              role: "group",
                              "aria-label": "Cat photo carousel, swipe to browse",
                          })
                          .class(`${frameClass} aspect-4/5 w-full shrink-0`),
                  ).children(cards(h, model, deck));

        return h.div
            .id(`portfolio-gallery-${h.props.placement}`)
            .attr("data-slot", "card-content")
            .class("px-(--card-spacing) relative flex min-h-0 flex-1 flex-col")
            .onMount(trackVisibility)
            .children(content, liveStatus(h, model, deck, unavailable));
    },
);

const lifeGallery = GalleryDef.fragment(
    (h, model: GalleryModel, deck: PhotoDeck, unavailable: boolean) => {
        const placement = h.props.placement;
        const desktop = placement === "life-desktop";

        const root = h.div.id(`portfolio-gallery-${placement}`).attrs({
            "data-design-node": desktop ? "B2q4fP" : "P9RRLh",
            "data-portfolio-section": desktop ? undefined : "personal-photos",
        });

        const sidebarSize = desktop
            ? "h-85 max-h-110 flex-none gap-2 max-lg:hidden"
            : "aspect-4/5 max-h-110 flex-none gap-2 lg:hidden";

        if (deck.photos.length === 0)
            return root
                .attr("data-slot", "empty")
                .class(`${emptyClass} ${sidebarSize}`)
                .attr("role", unavailable ? "status" : undefined)
                .onMount(trackVisibility)
                .children(
                    h.div
                        .attr("data-slot", "empty-header")
                        .class("flex max-w-sm flex-col items-center gap-2")
                        .children(emptyMedia(h, 26), emptyDescription(h, unavailable)),
                );

        return Carousel(
            root
                .attrs({ role: "group", "aria-label": "Life photo carousel, swipe to browse" })
                .class(
                    `flex min-w-0 flex-none flex-col ${desktop ? "max-lg:hidden" : "lg:hidden"}`,
                ),
        )
            .onMount(trackVisibility)
            .children(
                h.div
                    .class(`${frameClass} ${sidebarSize} w-full p-2.5`)
                    .children(cards(h, model, deck)),
                liveStatus(h, model, deck, unavailable),
            );
    },
);

const galleryView = GalleryDef.view((h, model) => {
    const result = h.queries.photos;
    const deck = deckFor(model, result);
    const unavailable = AsyncResult.isFailure(result);

    return h.props.placement === "cats"
        ? catsGallery(h, model, deck, unavailable)
        : lifeGallery(h, model, deck, unavailable);
});

export const GalleryNoDeps = GalleryDef.make({
    init: () => ({
        order: [],
        selectedKey: Option.none(),
        failedKeys: [],

        visible: false,
        shuffling: false,
        shuffleGeneration: 0,
        motion: Motion.cases.Resting.make({}),
        pauseNonce: 0,
        hovered: false,
        focused: false,
        documentVisible: false,
        reducedMotion: true,
    }),
    update: {
        ReceivedPhotos: ($, { keys }) => {
            const previous = $.model;
            const deck = reconcile(previous, keys);

            // The `shuffle` Subscription does the shuffle. It runs only in the browser, so a
            // Model the server rendered with photos still shuffles once it hydrates.
            if (keys.length > 0 && (previous.order.length === 0 || previous.shuffling))
                return UiStruct.evolve(deck, {
                    shuffling: true,
                    shuffleGeneration: (generation) => generation + 1,
                });

            if (keys.length === 0)
                return UiStruct.evolve(deck, {
                    shuffling: false,
                    shuffleGeneration: (generation) => generation + 1,
                });

            return deck;
        },
        ShuffledPhotos: ($, { generation, keys }) =>
            !$.model.shuffling || generation !== $.model.shuffleGeneration
                ? $.model
                : UiStruct.evolve(centered($.model), {
                      order: keys,
                      selectedKey: Arr.head(keys),
                      shuffling: false,
                  }),
        ChangedDocumentVisibility: ($, { visible }) =>
            settleEnvironment(UiStruct.evolve($.model, { documentVisible: visible }), () =>
                deckFor($.model, $.queries.photos),
            ),
        ChangedReducedMotion: ($, { reduced }) =>
            settleEnvironment(UiStruct.evolve($.model, { reducedMotion: reduced }), () =>
                deckFor($.model, $.queries.photos),
            ),
        ChangedVisibility: ($, { visible }) => {
            if ($.model.visible === visible) return $.model;

            const next = UiStruct.evolve($.model, { visible });

            return visible ? next : centered(next);
        },
        EnteredCarousel: ($) => $.evolve({ hovered: true }),
        LeftCarousel: ($) => $.evolve({ hovered: false }),
        FocusedCarousel: ($) => $.evolve({ focused: true }),
        BlurredCarousel: ($) => $.evolve({ focused: false }),
        StartedPointer: ($, { pointerId, x, y, at }) => {
            const model = $.model;

            const traits = traitsOf(model.motion);

            if (
                AsyncResult.getOrElse($.queries.photos, () => []).length < 2 ||
                model.shuffling ||
                Option.isSome(traits.exit) ||
                Option.isSome(traits.gesture)
            )
                return model;

            return $.evolve({
                motion: Motion.cases.Dragging.make({
                    gesture: {
                        pointerId,
                        startX: x,
                        startY: y,
                        lastX: x,
                        originX: traits.x,
                        lastAt: at,
                        velocity: 0,
                        horizontal: false,
                    },
                    peek: traits.peek,
                    x: traits.x,
                    velocity: 0,
                }),
            });
        },
        MovedPointer: ($, { pointerId, x, y, at }) => {
            const model = $.model;
            const active = gestureOf(model, pointerId);

            if (Option.isNone(active)) return model;

            const gesture = active.value;
            const offset = x - gesture.startX;
            const vertical = Math.abs(y - gesture.startY);

            if (!gesture.horizontal && vertical > 6 && vertical > Math.abs(offset))
                return centered(model);

            const horizontal =
                gesture.horizontal || (Math.abs(offset) > 6 && Math.abs(offset) > vertical);

            const velocity =
                at > gesture.lastAt
                    ? ((x - gesture.lastX) * 1_000) / (at - gesture.lastAt)
                    : gesture.velocity;

            const following = horizontal && !model.reducedMotion;

            return $.evolve({
                motion: Motion.cases.Dragging.make({
                    gesture: UiStruct.evolve(gesture, {
                        lastX: x,
                        lastAt: at,
                        velocity,
                        horizontal,
                    }),
                    peek: horizontal && offset > 0 ? -1 : 1,
                    x: following ? gesture.originX + offset * 0.7 : 0,
                    velocity: following ? velocity * 0.7 : 0,
                }),
            });
        },
        ReleasedPointer: ($, { pointerId, x, at }) => {
            const model = $.model;
            const active = gestureOf(model, pointerId);

            if (Option.isNone(active)) return model;

            const gesture = active.value;
            const offset = x - gesture.startX;
            const sinceMove = at - gesture.lastAt;

            const velocity =
                sinceMove > 100
                    ? 0
                    : x !== gesture.lastX && sinceMove > 0
                      ? ((x - gesture.lastX) * 1_000) / sinceMove
                      : gesture.velocity;

            const committed =
                gesture.horizontal && (Math.abs(offset) > 80 || Math.abs(velocity) > 400);

            const traits = traitsOf(model.motion);

            const snapping = (peek: Direction) =>
                UiStruct.evolve(model, {
                    motion: Motion.cases.Snapping.make({
                        peek,
                        x: traits.x,
                        velocity: traits.velocity,
                    }),
                });

            // Released, the card springs back unless an exit takes over.
            if (committed) {
                const direction = Math.abs(offset) > 80 ? offset : velocity;

                return beginExit(
                    snapping(traits.peek),
                    deckFor(model, $.queries.photos),
                    direction > 0 ? -1 : 1,
                    true,
                );
            }

            return model.reducedMotion ? centered(model) : snapping(1);
        },
        CancelledPointer: ($, { pointerId }) => {
            const model = $.model;

            if (Option.isNone(gestureOf(model, pointerId))) return model;

            const { x, velocity } = traitsOf(model.motion);

            return model.reducedMotion
                ? centered(model)
                : UiStruct.evolve(model, {
                      motion: Motion.cases.Snapping.make({ peek: 1, x, velocity }),
                  });
        },
        PressedArrow: ($, { delta }) =>
            Option.isSome(traitsOf($.model.motion).gesture)
                ? $.model
                : beginExit($.model, deckFor($.model, $.queries.photos), delta, true),
        TickedRotation: ($, { pauseNonce }) => {
            const model = $.model;

            if (
                pauseNonce !== model.pauseNonce ||
                !model.visible ||
                !model.documentVisible ||
                model.reducedMotion ||
                Option.isSome(traitsOf(model.motion).gesture) ||
                Option.isSome(traitsOf(model.motion).spring)
            )
                return model;

            return beginExit(model, deckFor(model, $.queries.photos), 1, false);
        },
        TickedFrame: ($, { delta }) =>
            $.model.documentVisible
                ? springFrame($.model, delta, () => deckFor($.model, $.queries.photos))
                : $.model,
        FailedImage: ($, { key }) =>
            $.model.failedKeys.includes(key) ||
            !deckFor($.model, $.queries.photos).positions.has(key)
                ? $.model
                : $.evolve({ failedKeys: (failed) => [...failed, key] }),
    },
    subscriptions: ({ model, queries }) => {
        const count = AsyncResult.getOrElse(queries.photos, () => []).length;

        return [
            HtmlSubscription.onVisibility((visible) =>
                GalleryMessage.ChangedDocumentVisibility({ visible }),
            ),
            HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (reduced) =>
                GalleryMessage.ChangedReducedMotion({ reduced }),
            ),
            model.documentVisible &&
                !model.reducedMotion &&
                Option.isSome(traitsOf(model.motion).spring) &&
                HtmlSubscription.onAnimationFrame((delta) => GalleryMessage.TickedFrame({ delta })),
            model.shuffling &&
                Subscription.make(
                    "shuffle",
                    [model.shuffleGeneration, ...model.order],
                    ([generation, ...keys]) =>
                        Stream.fromEffect(
                            Random.shuffle(keys).pipe(
                                Effect.map((shuffled) =>
                                    GalleryMessage.ShuffledPhotos({ generation, keys: shuffled }),
                                ),
                            ),
                        ),
                ),
            rotating(model, count) &&
                Subscription.make("rotation", model.pauseNonce, (pauseNonce) =>
                    Stream.fromEffect(
                        Effect.sleep("2500 millis").pipe(
                            Effect.as(GalleryMessage.TickedRotation({ pauseNonce })),
                        ),
                    ).pipe(Stream.forever),
                ),
        ];
    },
    view: galleryView,
});

/**
 * The photo gallery at one placement. Render one instance per placement, each under its own
 * key; instances share each tag's `ListPhotos` fetch and its one-minute refresh, so both life
 * placements cost one request. Without photos the server renders the empty state. A server
 * render that fetches photos shows them in fetched order, and each placement shuffles its deck
 * in the browser after hydration.
 */
export const Gallery = GalleryNoDeps.pipe(Component.provide(ListPhotos.layer));
