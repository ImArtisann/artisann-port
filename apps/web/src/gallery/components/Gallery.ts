import { Glyph, type IconGlyph } from "#components/Icon";
import { deckOf, keyAfter, positionOf, reconcileOrder, type PhotoDeck } from "#domain/PhotoDeck";
import { ListPhotos } from "#queries/ListPhotos";
import type { Photo, PhotoTag } from "@artisann-port/presence/photos";
import { ImageNotFound01Icon, ImagesIcon } from "@hugeicons-pro/core-solid-rounded";
import { Component, Mount, Subscription, UiSchema, UiStruct } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Array as Arr, Effect, Equal, Option, Queue, Random, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ApiError } from "../../lib/api-client.ts";

export const GalleryPlacement = Schema.Literals(["life-desktop", "life-mobile", "cats"]);

export type GalleryPlacement = typeof GalleryPlacement.Type;

const Direction = Schema.Literals([-1, 1]);

type Direction = typeof Direction.Type;

const Gesture = Schema.Struct({
    pointerId: Schema.Finite,
    startX: Schema.Finite,
    startY: Schema.Finite,
    lastX: Schema.Finite,
    originX: Schema.Finite,
    lastAt: Schema.Finite,
    velocity: Schema.Finite,
    horizontal: Schema.Boolean,
});

type Gesture = typeof Gesture.Type;

/** The top card's horizontal offset in pixels and its speed in pixels per second. */
const Travel = { x: Schema.Finite, velocity: Schema.Finite };

/**
 * What the top card is doing: resting in place, following a pointer's gesture, springing back to
 * rest, or leaving toward `delta` before the next photo takes its place. Only a moving card has
 * an offset and a speed.
 */
const Motion = Schema.Union([
    Schema.Struct({ phase: Schema.Literal("idle") }),
    Schema.Struct({ phase: Schema.Literal("dragging"), gesture: Gesture, ...Travel }),
    Schema.Struct({ phase: Schema.Literal("snapping"), ...Travel }),
    Schema.Struct({ phase: Schema.Literal("exiting"), delta: Direction, ...Travel }),
]);

type Motion = typeof Motion.Type;

const RESTING: Motion = { phase: "idle" };

const travelOf = (motion: Motion) =>
    motion.phase === "idle" ? { x: 0, velocity: 0 } : { x: motion.x, velocity: motion.velocity };

export const GalleryProps = Schema.Struct({ placement: GalleryPlacement });

export type GalleryProps = typeof GalleryProps.Type;

/**
 * One placement's deck. `order` holds photo keys only: the photos themselves stay in the
 * `photos` query, and the view lays them out in this order.
 */
export const GalleryModel = Schema.Struct({
    order: Schema.Array(Schema.String),
    selectedKey: Schema.OptionFromNullOr(Schema.String),
    failedKeys: Schema.Array(Schema.String),
    visible: Schema.Boolean,
    shuffling: Schema.Boolean,
    shuffleGeneration: Schema.Finite,
    motion: Motion,
    peek: Direction,
    /** Bumped by every user advance, which restarts the automatic rotation's wait. */
    pauseNonce: Schema.Finite,
    /** Pointer over or focus inside the carousel: automatic rotation waits for both to end. */
    hovered: Schema.Boolean,
    focused: Schema.Boolean,

    documentVisible: Schema.Boolean,
    reducedMotion: Schema.Boolean,
});

export type GalleryModel = typeof GalleryModel.Type;

export const GalleryMessage = UiSchema.TaggedEnum({
    ReceivedPhotos: { keys: Schema.Array(Schema.String) },
    ShuffledPhotos: { generation: Schema.Finite, keys: Schema.Array(Schema.String) },
    ChangedDocumentVisibility: { visible: Schema.Boolean },
    ChangedReducedMotion: { reduced: Schema.Boolean },
    ChangedVisibility: { visible: Schema.Boolean },
    EnteredCarousel: {},
    LeftCarousel: {},
    FocusedCarousel: {},
    BlurredCarousel: {},
    StartedPointer: {
        pointerId: Schema.Finite,
        x: Schema.Finite,
        y: Schema.Finite,
        at: Schema.Finite,
    },
    MovedPointer: {
        pointerId: Schema.Finite,
        x: Schema.Finite,
        y: Schema.Finite,
        at: Schema.Finite,
    },
    ReleasedPointer: { pointerId: Schema.Finite, x: Schema.Finite, at: Schema.Finite },
    CancelledPointer: { pointerId: Schema.Finite },
    PressedArrow: { delta: Direction },

    TickedRotation: { pauseNonce: Schema.Finite },
    TickedFrame: { delta: Schema.Finite },
    FailedImage: { key: Schema.String },
});

export type GalleryMessage = typeof GalleryMessage.Type;

/**
 * Reports whether at least a tenth of the element is in the viewport, on mount, on every
 * intersection change and on resize.
 */
export const TrackVisibility = Mount.makeStream("TrackVisibility", {}, (node: HTMLElement) =>
    Stream.callback<boolean>((queue) =>
        Effect.acquireRelease(
            Effect.sync(() => {
                const measure = () => {
                    const rect = node.getBoundingClientRect();

                    const area = rect.width * rect.height;

                    const width = Math.max(
                        0,
                        Math.min(rect.right, window.innerWidth) - Math.max(0, rect.left),
                    );

                    const height = Math.max(
                        0,
                        Math.min(rect.bottom, window.innerHeight) - Math.max(0, rect.top),
                    );

                    Queue.offerUnsafe(
                        queue,
                        area > 0 &&
                            node.getClientRects().length > 0 &&
                            (width * height) / area >= 0.1,
                    );
                };

                const observer = new IntersectionObserver(
                    (entries) => {
                        for (const entry of entries)
                            Queue.offerUnsafe(
                                queue,
                                entry.isIntersecting && entry.intersectionRatio >= 0.1,
                            );
                    },
                    { threshold: [0, 0.1] },
                );

                observer.observe(node);
                window.addEventListener("resize", measure, { passive: true });
                measure();

                return () => {
                    observer.disconnect();
                    window.removeEventListener("resize", measure);
                };
            }),
            (dispose) => Effect.sync(dispose),
        ),
    ).pipe(Stream.changes),
);

/**
 * Follows a primary-button press on the top card: captures the pointer, reports its moves,
 * release and cancellation (including lost capture and window blur), and stops following
 * once the Model ends the gesture, as when a vertical drag hands the page back to scrolling.
 */

export const TrackSwipe = Mount.makeStream(
    "TrackSwipe",
    { args: { ready: Schema.Boolean, pointerId: Schema.OptionFromNullOr(Schema.Finite) } },
    (node: HTMLElement, args, changes) =>
        Stream.callback<GalleryMessage>(
            Effect.fnUntraced(function* (queue) {
                let current = args;
                let tracked = Option.none<number>();
                const follows = (event: PointerEvent) => Option.contains(tracked, event.pointerId);

                const move = (event: PointerEvent) => {
                    if (!follows(event)) return;

                    Queue.offerUnsafe(
                        queue,
                        GalleryMessage.MovedPointer({
                            pointerId: event.pointerId,
                            x: event.clientX,
                            y: event.clientY,
                            at: event.timeStamp,
                        }),
                    );
                };

                const release = (event: PointerEvent) => {
                    if (!follows(event)) return;
                    Queue.offerUnsafe(
                        queue,
                        GalleryMessage.ReleasedPointer({
                            pointerId: event.pointerId,
                            x: event.clientX,
                            at: event.timeStamp,
                        }),
                    );
                    stop();
                };

                const cancel = (event: PointerEvent) => {
                    if (!follows(event)) return;
                    Queue.offerUnsafe(
                        queue,

                        GalleryMessage.CancelledPointer({ pointerId: event.pointerId }),
                    );
                    stop();
                };

                const blur = () => {
                    if (Option.isNone(tracked)) return;
                    Queue.offerUnsafe(
                        queue,
                        GalleryMessage.CancelledPointer({ pointerId: tracked.value }),
                    );

                    stop();
                };

                const stop = () => {
                    if (Option.isNone(tracked)) return;

                    const pointerId = tracked.value;

                    tracked = Option.none();
                    window.removeEventListener("pointermove", move);
                    window.removeEventListener("pointerup", release);
                    window.removeEventListener("pointercancel", cancel);
                    window.removeEventListener("blur", blur);
                    node.removeEventListener("lostpointercapture", cancel);

                    if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId);
                };

                const press = (event: PointerEvent) => {
                    if (event.button !== 0 || !current.ready || Option.isSome(tracked)) return;
                    node.setPointerCapture(event.pointerId);
                    tracked = Option.some(event.pointerId);
                    window.addEventListener("pointermove", move, { passive: true });
                    window.addEventListener("pointerup", release);
                    window.addEventListener("pointercancel", cancel);
                    window.addEventListener("blur", blur);
                    node.addEventListener("lostpointercapture", cancel);
                    Queue.offerUnsafe(
                        queue,
                        GalleryMessage.StartedPointer({
                            pointerId: event.pointerId,
                            x: event.clientX,
                            y: event.clientY,
                            at: event.timeStamp,
                        }),
                    );
                };

                yield* Effect.acquireRelease(
                    Effect.sync(() => node.addEventListener("pointerdown", press)),
                    () =>
                        Effect.sync(() => {
                            node.removeEventListener("pointerdown", press);
                            stop();
                        }),
                );
                yield* changes.pipe(
                    Stream.runForEach((next) =>
                        Effect.sync(() => {
                            const ended = Option.exists(
                                tracked,
                                (pointerId) =>
                                    Option.contains(current.pointerId, pointerId) &&
                                    !Option.contains(next.pointerId, pointerId),
                            );

                            current = next;

                            if (ended) stop();
                        }),
                    ),
                    Effect.forkScoped,
                );
            }),
        ),
);

const GalleryDef = Html.component({
    name: "Gallery",
    props: GalleryProps,
    model: GalleryModel,
    message: GalleryMessage,
    queries: {
        photos: {
            query: ListPhotos,
            args: ({ props }) =>
                ({ tag: props.placement === "cats" ? "cats" : "life" }) satisfies {
                    readonly tag: PhotoTag;
                },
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

type PhotosResult = AsyncResult.AsyncResult<readonly Photo[], ApiError>;

/** One shared empty list, so `deckOf`'s per-list cache keeps its deck while nothing is loaded. */
const NO_PHOTOS: readonly Photo[] = [];

/** The latest photos, kept through a failed refresh, as the previous gallery kept them. */
const photosOf = (result: PhotosResult): readonly Photo[] =>
    AsyncResult.getOrElse(result, () => NO_PHOTOS);

const deckFor = (model: GalleryModel, result: PhotosResult): PhotoDeck =>
    deckOf(model.order, photosOf(result));

/** The gesture that `pointerId` is making, if any. */
const gestureOf = (model: GalleryModel, pointerId: number): Option.Option<Gesture> =>
    model.motion.phase === "dragging" && model.motion.gesture.pointerId === pointerId
        ? Option.some(model.motion.gesture)
        : Option.none();

const centered = (model: GalleryModel): GalleryModel =>
    UiStruct.evolve(model, { motion: RESTING, peek: 1 });

const advance = (model: GalleryModel, deck: PhotoDeck, delta: Direction): GalleryModel =>
    UiStruct.evolve(centered(model), { selectedKey: keyAfter(deck, model.selectedKey, delta) });

const reconcile = (model: GalleryModel, keys: readonly string[]): GalleryModel => {
    const { order, selectedKey } = reconcileOrder(model.order, model.selectedKey, keys);
    const fetched = new Set(keys);

    const reconciled = UiStruct.evolve(model, {
        order,
        selectedKey,
        failedKeys: (failed) => failed.filter((key) => fetched.has(key)),
    });

    return !Equal.equals(selectedKey, model.selectedKey) || order.length < 2
        ? centered(reconciled)
        : reconciled;
};

const beginExit = (
    model: GalleryModel,
    deck: PhotoDeck,
    delta: Direction,
    byUser: boolean,
): GalleryModel => {
    if (deck.keys.length < 2 || model.shuffling || model.motion.phase === "exiting") return model;

    const next = UiStruct.evolve(model, {
        peek: delta,
        pauseNonce: (pauseNonce) => pauseNonce + (byUser ? 1 : 0),
    });

    return model.reducedMotion
        ? advance(next, deck, delta)
        : UiStruct.evolve(next, {
              motion: { phase: "exiting", delta, ...travelOf(model.motion) },
          });
};

/** One spring step. `deck` is read only when an exit completes and the next photo is chosen. */
const springFrame = (model: GalleryModel, delta: number, deck: () => PhotoDeck): GalleryModel => {
    const { motion } = model;

    if (motion.phase !== "snapping" && motion.phase !== "exiting") return model;

    const exiting = motion.phase === "exiting";
    const target = exiting ? -motion.delta * 400 : 0;
    const stiffness = exiting ? 400 : 600;
    const damping = exiting ? 40 : 30;
    const elapsed = Math.min(32, Math.max(0, delta)) / 1_000;
    const steps = Math.max(1, Math.ceil(elapsed * 120));
    const step = elapsed / steps;
    let { x, velocity } = motion;

    for (let index = 0; index < steps; index += 1) {
        velocity += (-stiffness * (x - target) - damping * velocity) * step;
        x += velocity * step;
    }

    if (Math.abs(x - target) < 0.5 && Math.abs(velocity) < 5) {
        return exiting ? advance(model, deck(), motion.delta) : centered(model);
    }

    return UiStruct.evolve(model, { motion: { ...motion, x, velocity } });
};

/** Brings a deck in line with the document's visibility and the reduced-motion preference. */
const settleEnvironment = (model: GalleryModel, deck: () => PhotoDeck): GalleryModel => {
    const { motion } = model;

    if (model.reducedMotion && motion.phase === "exiting")
        return advance(model, deck(), motion.delta);

    if (model.reducedMotion && motion.phase === "snapping") return centered(model);

    if (!model.documentVisible && motion.phase === "dragging") return centered(model);

    if (model.reducedMotion && motion.phase === "dragging" && motion.x !== 0)
        return UiStruct.evolve(model, { motion: { ...motion, x: 0, velocity: 0 } });

    return model;
};

/** Whether the carousel is advancing on its own; it never moves under the pointer or focus. */
const rotating = (model: GalleryModel, count: number): boolean =>
    model.documentVisible &&
    !model.reducedMotion &&
    model.visible &&
    count > 1 &&
    !model.shuffling &&
    !model.hovered &&
    !model.focused;

const Icon = <M>(h: Html.H<M>, glyph: IconGlyph, size: number) =>
    Glyph(h, glyph).attrs({
        viewBox: "0 0 24 24",
        width: String(size),
        height: String(size),
        fill: "none",
        "aria-hidden": "true",
    });

/** The top card follows the drag and tilts up to 15° at 200px; reduced motion keeps it flat. */
const cardStyle = (model: GalleryModel, offset: number, swipeable: boolean) => {
    const top = offset === 0;

    const { x } = travelOf(model.motion);

    const tilt = top && !model.reducedMotion ? Math.max(-15, Math.min(15, (x * 15) / 200)) : 0;

    return {
        zIndex: String(3 - offset),
        transform: `translateX(${top ? x : 0}px) rotate(${tilt}deg)`,
        willChange: swipeable ? "transform" : "auto",
    };
};

const photoContent = GalleryDef.fragment((h, model: GalleryModel, photo: Photo, alt: string) =>
    model.failedKeys.includes(photo.key)
        ? h.div
              .class("flex flex-col items-center gap-2")
              .children(
                  Icon(h, ImageNotFound01Icon, 28),
                  h.p
                      .class("text-image-caption text-muted-foreground")
                      .children("Photo unavailable"),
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

    const canSwipe = photos.length > 1;
    const photoNoun = h.props.placement === "cats" ? "Cat photo" : "Life photo";

    return h.div.class("relative size-full min-h-0 rounded-xl").children(
        ...Array.from({ length: Math.min(2, photos.length) }, (_, offset) => {
            const top = offset === 0;
            const index = (position + (top ? 0 : model.peek) + photos.length) % photos.length;
            const photo = photos[index];

            if (photo === undefined) return null;

            const swipeable = top && canSwipe;

            const card = h.div
                .key(photo.key)
                .attr("aria-hidden", top ? "false" : "true")
                .class(
                    `absolute inset-0 flex items-center justify-center overflow-hidden rounded-xl bg-muted${swipeable ? " cursor-grab touch-pan-y active:cursor-grabbing" : ""}${!top ? " pointer-events-none" : ""}`,
                )
                .style(cardStyle(model, offset, swipeable))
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
                                  !model.shuffling &&
                                  (model.motion.phase === "idle" ||
                                      model.motion.phase === "snapping"),
                              pointerId:
                                  model.motion.phase === "dragging"
                                      ? Option.some(model.motion.gesture.pointerId)
                                      : Option.none(),
                          }),
                      )
                      .children(content)
                : card.children(content);
        }),
    );
});

/** Makes a div the keyboard- and pointer-aware carousel: arrows advance, hover and focus pause. */
const Carousel = <
    B extends Html.Element<GalleryMessage, unknown, Html.EventsOf<"div">, HTMLDivElement, "div">,
>(
    builder: B,
): B =>
    builder
        .on("pointerenter", ({ pointerType }) =>
            pointerType === "touch" ? undefined : GalleryMessage.EnteredCarousel(),
        )
        .on("pointerleave", ({ pointerType }) =>
            pointerType === "touch" ? undefined : GalleryMessage.LeftCarousel(),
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
        .children(Icon(h, ImagesIcon, size)),
);

const emptyDescription = GalleryDef.fragment((h, unavailable: boolean) => {
    const placement = h.props.placement;
    const cats = placement === "cats";

    return h.div
        .attr("data-slot", "empty-description")
        .class(
            `text-caption text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary${placement === "life-desktop" ? " text-aside" : ""}`,
        )
        .children(
            unavailable
                ? `${cats ? "Cat" : "Life"} photos are temporarily unavailable.`
                : cats
                  ? "Cat photos go here"
                  : "A few moments from my life",
        );
});

const liveStatus = GalleryDef.fragment(
    (h, model: GalleryModel, deck: PhotoDeck, unavailable: boolean) => {
        const cats = h.props.placement === "cats";
        const count = deck.photos.length;
        const position = positionOf(deck, model.selectedKey);
        const current = deck.photos[position];
        const alt = `${cats ? "Cat" : "Life"} photo ${position + 1} of ${count}`;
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
        motion: RESTING,
        peek: 1 as const,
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

            return !visible && $.model.motion.phase !== "idle" ? centered(next) : next;
        },
        EnteredCarousel: ($) => $.evolve({ hovered: true }),
        LeftCarousel: ($) => $.evolve({ hovered: false }),
        FocusedCarousel: ($) => $.evolve({ focused: true }),
        BlurredCarousel: ($) => $.evolve({ focused: false }),
        StartedPointer: ($, { pointerId, x, y, at }) => {
            const model = $.model;

            if (
                photosOf($.queries.photos).length < 2 ||
                model.shuffling ||
                model.motion.phase === "exiting" ||
                model.motion.phase === "dragging"
            )
                return model;

            const cardX = travelOf(model.motion).x;

            return $.evolve({
                motion: {
                    phase: "dragging",
                    gesture: {
                        pointerId,
                        startX: x,
                        startY: y,
                        lastX: x,
                        originX: cardX,
                        lastAt: at,
                        velocity: 0,
                        horizontal: false,
                    },
                    x: cardX,
                    velocity: 0,
                },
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
                peek: horizontal && offset > 0 ? -1 : 1,
                motion: {
                    phase: "dragging",
                    gesture: UiStruct.evolve(gesture, {
                        lastX: x,
                        lastAt: at,
                        velocity,
                        horizontal,
                    }),
                    x: following ? gesture.originX + offset * 0.7 : 0,
                    velocity: following ? velocity * 0.7 : 0,
                },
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

            // Released, the card springs back unless an exit takes over.
            const next = UiStruct.evolve(model, {
                motion: { phase: "snapping", ...travelOf(model.motion) },
            });

            if (committed) {
                const direction = Math.abs(offset) > 80 ? offset : velocity;

                return beginExit(
                    next,
                    deckFor(model, $.queries.photos),
                    direction > 0 ? -1 : 1,
                    true,
                );
            }

            return model.reducedMotion ? centered(next) : UiStruct.evolve(next, { peek: 1 });
        },
        CancelledPointer: ($, { pointerId }) => {
            const model = $.model;

            if (Option.isNone(gestureOf(model, pointerId))) return model;

            const next = UiStruct.evolve(model, {
                motion: { phase: "snapping", ...travelOf(model.motion) },
                peek: 1,
            });

            return model.reducedMotion ? centered(next) : next;
        },
        PressedArrow: ($, { delta }) =>
            $.model.motion.phase === "dragging"
                ? $.model
                : beginExit($.model, deckFor($.model, $.queries.photos), delta, true),
        TickedRotation: ($, { pauseNonce }) => {
            const model = $.model;

            if (
                pauseNonce !== model.pauseNonce ||
                !model.visible ||
                !model.documentVisible ||
                model.reducedMotion ||
                model.motion.phase !== "idle"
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
        const count = photosOf(queries.photos).length;

        return [
            HtmlSubscription.onVisibility((visible) =>
                GalleryMessage.ChangedDocumentVisibility({ visible }),
            ),
            HtmlSubscription.onMediaQuery("(prefers-reduced-motion: reduce)", (reduced) =>
                GalleryMessage.ChangedReducedMotion({ reduced }),
            ),
            model.documentVisible &&
                !model.reducedMotion &&
                (model.motion.phase === "snapping" || model.motion.phase === "exiting") &&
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
