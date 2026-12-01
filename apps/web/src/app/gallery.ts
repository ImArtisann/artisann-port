import { Photo, PhotoTag } from "@artisann-port/presence/photos";
import { ImageNotFound01Icon, ImagesIcon } from "@hugeicons-pro/core-solid-rounded";
import { Component, Mount, Query, Subscription, UiSchema } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Effect, Queue, Random, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { ApiError, PortfolioHttp } from "../lib/api-client.ts";

export const GalleryPlacement = Schema.Literals(["life-desktop", "life-mobile", "cats"]);
export type GalleryPlacement = typeof GalleryPlacement.Type;
const Direction = Schema.Literals([-1, 1]);
type Direction = typeof Direction.Type;
const Gesture = Schema.Struct({
    pointerId: Schema.Number,
    startX: Schema.Number,
    startY: Schema.Number,
    lastX: Schema.Number,
    originX: Schema.Number,
    lastAt: Schema.Number,
    velocity: Schema.Number,
    horizontal: Schema.Boolean,
});

/** One tag's photos, refetched every minute while a placement shows them. */
export class ListPhotos extends Query.Service<ListPhotos>()("portfolio/ListPhotos", {
    args: { tag: PhotoTag },
    success: Schema.Array(Photo),
    error: ApiError,
    staleTime: "60 seconds",
    refetchInterval: "60 seconds",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;
            return ({ tag }) => http.photos(tag);
        }),
    );
}

export const GalleryProps = Schema.Struct({ placement: GalleryPlacement });
export type GalleryProps = typeof GalleryProps.Type;

/**
 * One placement's deck. `order` holds photo keys only: the photos themselves stay in the
 * `photos` query, and the view lays them out in this order.
 */
export const GalleryModel = Schema.Struct({
    order: Schema.Array(Schema.String),
    selectedKey: Schema.NullOr(Schema.String),
    failedKeys: Schema.Array(Schema.String),
    visible: Schema.Boolean,
    shuffling: Schema.Boolean,
    shuffleGeneration: Schema.Number,
    phase: Schema.Literals(["idle", "dragging", "snapping", "exiting"]),
    gesture: Schema.NullOr(Gesture),
    x: Schema.Number,
    velocity: Schema.Number,
    peek: Direction,
    exitDelta: Direction,
    /** Bumped by every user advance, which restarts the automatic rotation's wait. */
    pauseNonce: Schema.Number,
    /** Pointer over or focus inside the carousel: automatic rotation waits for both to end. */
    hovered: Schema.Boolean,
    focused: Schema.Boolean,
    documentVisible: Schema.Boolean,
    reducedMotion: Schema.Boolean,
});
export type GalleryModel = typeof GalleryModel.Type;

export const GalleryMessage = UiSchema.TaggedEnum({
    ReceivedPhotos: { keys: Schema.Array(Schema.String) },
    ShuffledPhotos: { generation: Schema.Number, keys: Schema.Array(Schema.String) },
    ChangedDocumentVisibility: { visible: Schema.Boolean },
    ChangedReducedMotion: { reduced: Schema.Boolean },
    ChangedVisibility: { visible: Schema.Boolean },
    EnteredCarousel: {},
    LeftCarousel: {},
    FocusedCarousel: {},
    BlurredCarousel: {},
    StartedPointer: {
        pointerId: Schema.Number,
        x: Schema.Number,
        y: Schema.Number,
        at: Schema.Number,
    },
    MovedPointer: {
        pointerId: Schema.Number,
        x: Schema.Number,
        y: Schema.Number,
        at: Schema.Number,
    },
    ReleasedPointer: { pointerId: Schema.Number, x: Schema.Number, at: Schema.Number },
    CanceledPointer: { pointerId: Schema.Number },
    PressedArrow: { delta: Direction },
    AutoAdvanced: { pauseNonce: Schema.Number },
    TickedFrame: { delta: Schema.Number },
    FailedImage: { key: Schema.String },
});
export type GalleryMessage = typeof GalleryMessage.Type;
type SwipeMessage = Extract<
    GalleryMessage,
    { readonly _tag: "StartedPointer" | "MovedPointer" | "ReleasedPointer" | "CanceledPointer" }
>;

/**
 * Reports whether at least a tenth of the element is in the viewport, on mount, on every
 * intersection change and on resize.
 */
export const TrackVisibility = Mount.makeStream("TrackVisibility", {}, (node: HTMLElement) =>
    Stream.callback<boolean>((queue) =>
        Effect.acquireRelease(
            Effect.sync(() => {
                let last: boolean | undefined;
                const emit = (visible: boolean) => {
                    if (last === visible) return;
                    last = visible;
                    Queue.offerUnsafe(queue, visible);
                };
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
                    emit(
                        area > 0 &&
                            node.getClientRects().length > 0 &&
                            (width * height) / area >= 0.1,
                    );
                };
                const observer = new IntersectionObserver(
                    (entries) => {
                        for (const entry of entries)
                            emit(entry.isIntersecting && entry.intersectionRatio >= 0.1);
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
    ),
);

/**
 * Follows a primary-button press on the top card: captures the pointer, reports its moves,
 * release and cancellation (including lost capture and window blur), and stops following
 * once the Model ends the gesture, as when a vertical drag hands the page back to scrolling.
 */
export const TrackSwipe = Mount.makeStream(
    "TrackSwipe",
    { args: { ready: Schema.Boolean, pointerId: Schema.NullOr(Schema.Number) } },
    (node: HTMLElement, args, changes) =>
        Stream.callback<SwipeMessage>(
            Effect.fnUntraced(function* (queue) {
                let current = args;
                let tracked: number | null = null;
                const move = (event: PointerEvent) => {
                    if (event.pointerId !== tracked) return;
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
                    if (event.pointerId !== tracked) return;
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
                    if (event.pointerId !== tracked) return;
                    Queue.offerUnsafe(
                        queue,
                        GalleryMessage.CanceledPointer({ pointerId: event.pointerId }),
                    );
                    stop();
                };
                const blur = () => {
                    if (tracked === null) return;
                    Queue.offerUnsafe(
                        queue,
                        GalleryMessage.CanceledPointer({ pointerId: tracked }),
                    );
                    stop();
                };
                const stop = () => {
                    if (tracked === null) return;
                    const pointerId = tracked;
                    tracked = null;
                    window.removeEventListener("pointermove", move);
                    window.removeEventListener("pointerup", release);
                    window.removeEventListener("pointercancel", cancel);
                    window.removeEventListener("blur", blur);
                    node.removeEventListener("lostpointercapture", cancel);
                    if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId);
                };
                const press = (event: PointerEvent) => {
                    if (event.button !== 0 || !current.ready || tracked !== null) return;
                    node.setPointerCapture(event.pointerId);
                    tracked = event.pointerId;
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
                            const ended =
                                tracked !== null &&
                                current.pointerId === tracked &&
                                next.pointerId !== tracked;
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
});

type PhotosResult = AsyncResult.AsyncResult<readonly Photo[], ApiError>;

const NO_PHOTOS: readonly Photo[] = [];

/** The latest photos, kept through a failed refresh, as the previous gallery kept them. */
const photosOf = (result: PhotosResult): readonly Photo[] =>
    AsyncResult.isSuccess(result)
        ? result.value
        : AsyncResult.isFailure(result) && result.previousSuccess._tag === "Some"
          ? result.previousSuccess.value.value
          : NO_PHOTOS;

interface PhotoDeck {
    readonly photos: readonly Photo[];
    readonly keys: readonly string[];
    readonly positions: ReadonlyMap<string, number>;
}

const decks = new WeakMap<readonly Photo[], WeakMap<readonly string[], PhotoDeck>>();

/**
 * The deck: `order` first, then any photo it doesn't know yet, as fetched. It is cached by
 * both arrays, so animation frames and pointer moves, which change neither, reuse it.
 */
const deckOf = (order: readonly string[], photos: readonly Photo[]): PhotoDeck => {
    let byOrder = decks.get(photos);
    if (byOrder === undefined) {
        byOrder = new WeakMap();
        decks.set(photos, byOrder);
    }
    const cached = byOrder.get(order);
    if (cached !== undefined) return cached;
    const byKey = new Map(photos.map((photo) => [photo.key, photo]));
    const known = new Set(order);
    const deck: Photo[] = [];
    for (const key of order) {
        const photo = byKey.get(key);
        if (photo !== undefined) deck.push(photo);
    }
    for (const photo of photos) if (!known.has(photo.key)) deck.push(photo);
    const keys = deck.map(({ key }) => key);
    const built: PhotoDeck = {
        photos: deck,
        keys,
        positions: new Map(keys.map((key, index) => [key, index])),
    };
    byOrder.set(order, built);
    return built;
};

const deckFor = (model: GalleryModel, result: PhotosResult): PhotoDeck =>
    deckOf(model.order, photosOf(result));

const positionOf = (deck: PhotoDeck, selectedKey: string | null): number =>
    (selectedKey === null ? undefined : deck.positions.get(selectedKey)) ?? 0;
const centered = (model: GalleryModel): GalleryModel => ({
    ...model,
    phase: "idle",
    gesture: null,
    x: 0,
    velocity: 0,
    peek: 1,
});
const advance = (model: GalleryModel, deck: PhotoDeck, delta: Direction): GalleryModel => ({
    ...centered(model),
    selectedKey:
        deck.keys[
            (positionOf(deck, model.selectedKey) + delta + deck.keys.length) % deck.keys.length
        ] ?? null,
});

const reconcile = (model: GalleryModel, keys: readonly string[]): GalleryModel => {
    const next = new Set(keys);
    const previous = new Set(model.order);
    const ordering = model.order.filter((key) => next.has(key));
    for (const key of keys) if (!previous.has(key)) ordering.push(key);
    let selectedKey = model.selectedKey;
    if (selectedKey === null || !next.has(selectedKey)) {
        const previousPosition = model.order.indexOf(selectedKey ?? "");
        selectedKey = null;
        for (
            let index = previousPosition + 1;
            previousPosition >= 0 && index < model.order.length;
            index += 1
        ) {
            const successor = model.order[index];
            if (successor !== undefined && next.has(successor)) {
                selectedKey = successor;
                break;
            }
        }
        selectedKey ??= ordering[0] ?? null;
    }
    const reconciled: GalleryModel = {
        ...model,
        order: ordering,
        selectedKey,
        failedKeys: model.failedKeys.filter((key) => next.has(key)),
    };
    return selectedKey !== model.selectedKey || ordering.length < 2
        ? centered(reconciled)
        : reconciled;
};

const beginExit = (
    model: GalleryModel,
    deck: PhotoDeck,
    delta: Direction,
    byUser: boolean,
): GalleryModel => {
    if (deck.keys.length < 2 || model.shuffling || model.phase === "exiting") return model;
    const next: GalleryModel = {
        ...model,
        gesture: null,
        peek: delta,
        exitDelta: delta,
        pauseNonce: model.pauseNonce + (byUser ? 1 : 0),
    };
    return model.reducedMotion ? advance(next, deck, delta) : { ...next, phase: "exiting" };
};

/** One spring step. `deck` is read only when an exit completes and the next photo is chosen. */
const springFrame = (model: GalleryModel, delta: number, deck: () => PhotoDeck): GalleryModel => {
    if (model.phase !== "snapping" && model.phase !== "exiting") return model;
    const exiting = model.phase === "exiting";
    const target = exiting ? -model.exitDelta * 400 : 0;
    const stiffness = exiting ? 400 : 600;
    const damping = exiting ? 40 : 30;
    const elapsed = Math.min(32, Math.max(0, delta)) / 1_000;
    const steps = Math.max(1, Math.ceil(elapsed * 120));
    const step = elapsed / steps;
    let x = model.x;
    let velocity = model.velocity;
    for (let index = 0; index < steps; index += 1) {
        velocity += (-stiffness * (x - target) - damping * velocity) * step;
        x += velocity * step;
    }
    if (Math.abs(x - target) < 0.5 && Math.abs(velocity) < 5) {
        return exiting ? advance(model, deck(), model.exitDelta) : centered(model);
    }
    return { ...model, x, velocity };
};

/** Brings a deck in line with the document's visibility and the reduced-motion preference. */
const settleEnvironment = (model: GalleryModel, deck: () => PhotoDeck): GalleryModel => {
    if (model.reducedMotion && model.phase === "exiting")
        return advance(model, deck(), model.exitDelta);
    if (model.reducedMotion && model.phase === "snapping") return centered(model);
    if (!model.documentVisible && model.gesture !== null) return centered(model);
    if (model.reducedMotion && model.x !== 0) return { ...model, x: 0, velocity: 0 };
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

type GalleryH = Html.H<GalleryMessage>;

const Icon = (h: GalleryH, image: typeof ImagesIcon, size: number) =>
    h.svg
        .attrs({
            viewBox: "0 0 24 24",
            width: String(size),
            height: String(size),
            fill: "none",
            "aria-hidden": "true",
        })
        .children(
            ...image.map(([, attributes]) => {
                const path = h.path.attrs(
                    Object.fromEntries(
                        Object.entries(attributes).flatMap(([name, value]) =>
                            name === "key"
                                ? []
                                : [
                                      [
                                          name.replace(
                                              /[A-Z]/gu,
                                              (letter) => `-${letter.toLowerCase()}`,
                                          ),
                                          String(value),
                                      ],
                                  ],
                        ),
                    ),
                );
                const key = attributes["key"];
                return key === undefined ? path : path.key(String(key));
            }),
        );

const Cards = (h: GalleryH, model: GalleryModel, deck: PhotoDeck, placement: GalleryPlacement) => {
    const photos = deck.photos;
    const position = positionOf(deck, model.selectedKey);
    const canSwipe = photos.length > 1;
    const photoNoun = placement === "cats" ? "Cat photo" : "Life photo";
    return h.div.class("relative size-full min-h-0 rounded-xl").children(
        ...Array.from({ length: Math.min(2, photos.length) }, (_, offset) => {
            const top = offset === 0;
            const index = (position + (top ? 0 : model.peek) + photos.length) % photos.length;
            const photo = photos[index];
            if (photo === undefined) return null;
            const card = h.div
                .key(photo.key)
                .attr("aria-hidden", top ? "false" : "true")
                .class(
                    `absolute inset-0 flex items-center justify-center overflow-hidden rounded-xl bg-muted${top && canSwipe ? " cursor-grab touch-pan-y active:cursor-grabbing" : ""}${!top ? " pointer-events-none" : ""}`,
                )
                .style({
                    zIndex: String(3 - offset),
                    transform: `translateX(${top ? model.x : 0}px) rotate(${top && !model.reducedMotion ? Math.max(-15, Math.min(15, (model.x * 15) / 200)) : 0}deg)`,
                    willChange: top && canSwipe ? "transform" : "auto",
                })
                .attr("data-gallery-top", top ? "" : undefined);
            const content = model.failedKeys.includes(photo.key)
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
                          alt: top ? `${photoNoun} ${index + 1} of ${photos.length}` : "",
                          loading: "lazy",
                          decoding: "async",
                          draggable: "false",
                      })
                      .on("error", GalleryMessage.FailedImage({ key: photo.key }))
                      .class("size-full rounded-xl object-cover select-none");
            return top && canSwipe
                ? card
                      .onMount(
                          TrackSwipe({
                              ready:
                                  !model.shuffling &&
                                  model.phase !== "exiting" &&
                                  model.gesture === null,
                              pointerId: model.gesture?.pointerId ?? null,
                          }),
                      )
                      .children(content)
                : card.children(content);
        }),
    );
};

const ARROW_DELTAS = new Map<string, Direction>([
    ["ArrowLeft", -1],
    ["ArrowRight", 1],
]);

/** The div builder behind `h.div`, without its shorthand call signature. */
type DivBuilder = Omit<GalleryH["div"], never>;

const Carousel = (builder: DivBuilder) =>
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
            ({ key }) => {
                const delta = ARROW_DELTAS.get(key);
                return delta === undefined ? undefined : GalleryMessage.PressedArrow({ delta });
            },
            { preventDefault: true },
        );

const emptyClass =
    "flex w-full min-w-0 flex-col items-center justify-center rounded-xl bg-muted p-6 text-center text-caption text-muted-foreground";
const emptyMediaClass =
    "flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0 bg-transparent";
const descriptionClass =
    "text-caption text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary";
const frameClass =
    "relative flex min-w-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-muted/40";

const trackVisibility = TrackVisibility().pipe(
    Mount.map((visible) => GalleryMessage.ChangedVisibility({ visible })),
);

const galleryView = GalleryDef.view((h, model) => {
    const placement = h.props.placement;
    const result = h.queries.photos;
    const deck = deckFor(model, result);
    const photos = deck.photos;
    const unavailable = AsyncResult.isFailure(result);
    const cats = placement === "cats";
    const desktop = placement === "life-desktop";
    const count = photos.length;
    const position = positionOf(deck, model.selectedKey);
    const current = photos[position];
    const alt = `${cats ? "Cat" : "Life"} photo ${position + 1} of ${count}`;
    const status = `${current === undefined ? "" : `${alt}. `}${unavailable ? "Photo updates are temporarily unavailable." : ""}`;
    const media = (size: number) =>
        h.div
            .attrs({ "data-slot": "empty-icon", "data-variant": "default" })
            .class(emptyMediaClass)
            .children(Icon(h, ImagesIcon, size));
    const description = h.div
        .attr("data-slot", "empty-description")
        .class(`${descriptionClass}${desktop ? " text-aside" : ""}`)
        .children(
            unavailable
                ? `${cats ? "Cat" : "Life"} photos are temporarily unavailable.`
                : cats
                  ? "Cat photos go here"
                  : "A few moments from my life",
        );
    const liveStatus = h.p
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
    const rootId = `portfolio-gallery-${placement}`;
    if (cats) {
        const content =
            count === 0
                ? h.div
                      .attr("data-slot", "empty")
                      .class(`${emptyClass} aspect-4/5 min-h-0 flex-1 gap-3`)
                      .attr("role", unavailable ? "status" : undefined)
                      .children(media(32), description)
                : Carousel(
                      h.div
                          .attrs({
                              role: "group",
                              "aria-label": "Cat photo carousel, swipe to browse",
                          })
                          .class(`${frameClass} aspect-4/5 w-full shrink-0`),
                  ).children(Cards(h, model, deck, placement));
        return h.div
            .id(rootId)
            .attr("data-slot", "card-content")
            .class("px-(--card-spacing) relative flex min-h-0 flex-1 flex-col")
            .onMount(trackVisibility)
            .children(content, liveStatus);
    }
    const root = h.div.id(rootId).attrs({
        "data-design-node": desktop ? "B2q4fP" : "P9RRLh",
        "data-portfolio-section": desktop ? undefined : "personal-photos",
    });
    const sidebarSize = desktop
        ? "h-85 max-h-110 flex-none gap-2 max-lg:hidden"
        : "aspect-4/5 max-h-110 flex-none gap-2 lg:hidden";
    if (count === 0)
        return root
            .attr("data-slot", "empty")
            .class(`${emptyClass} ${sidebarSize}`)
            .attr("role", unavailable ? "status" : undefined)
            .onMount(trackVisibility)
            .children(
                h.div
                    .attr("data-slot", "empty-header")
                    .class("flex max-w-sm flex-col items-center gap-2")
                    .children(media(26), description),
            );
    return Carousel(
        root
            .attrs({ role: "group", "aria-label": "Life photo carousel, swipe to browse" })
            .class(`flex min-w-0 flex-none flex-col ${desktop ? "max-lg:hidden" : "lg:hidden"}`),
    )
        .onMount(trackVisibility)
        .children(
            h.div
                .class(`${frameClass} ${sidebarSize} w-full p-2.5`)
                .children(Cards(h, model, deck, placement)),
            liveStatus,
        );
});

export const GalleryNoDeps = GalleryDef.make({
    init: () => ({
        order: [],
        selectedKey: null,
        failedKeys: [],
        visible: false,
        shuffling: false,
        shuffleGeneration: 0,
        phase: "idle" as const,
        gesture: null,
        x: 0,
        velocity: 0,
        peek: 1 as const,
        exitDelta: 1 as const,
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
                return {
                    ...deck,
                    shuffling: true,
                    shuffleGeneration: previous.shuffleGeneration + 1,
                };
            if (keys.length === 0)
                return {
                    ...deck,
                    shuffling: false,
                    shuffleGeneration: previous.shuffleGeneration + 1,
                };
            return deck;
        },
        ShuffledPhotos: ($, { generation, keys }) =>
            !$.model.shuffling || generation !== $.model.shuffleGeneration
                ? $.model
                : {
                      ...centered($.model),
                      order: keys,
                      selectedKey: keys[0] ?? null,
                      shuffling: false,
                  },
        ChangedDocumentVisibility: ($, { visible }) =>
            settleEnvironment({ ...$.model, documentVisible: visible }, () =>
                deckFor($.model, $.queries.photos),
            ),
        ChangedReducedMotion: ($, { reduced }) =>
            settleEnvironment({ ...$.model, reducedMotion: reduced }, () =>
                deckFor($.model, $.queries.photos),
            ),
        ChangedVisibility: ($, { visible }) => {
            if ($.model.visible === visible) return $.model;
            const next = { ...$.model, visible };
            return !visible && $.model.phase !== "idle" ? centered(next) : next;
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
                model.phase === "exiting" ||
                model.gesture !== null
            )
                return model;
            return {
                ...model,
                phase: "dragging" as const,
                velocity: 0,
                gesture: {
                    pointerId,
                    startX: x,
                    startY: y,
                    lastX: x,
                    originX: model.x,
                    lastAt: at,
                    velocity: 0,
                    horizontal: false,
                },
            };
        },
        MovedPointer: ($, { pointerId, x, y, at }) => {
            const model = $.model;
            const gesture = model.gesture;
            if (gesture === null || gesture.pointerId !== pointerId) return model;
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
            return {
                ...model,
                x: horizontal && !model.reducedMotion ? gesture.originX + offset * 0.7 : 0,
                velocity: horizontal && !model.reducedMotion ? velocity * 0.7 : 0,
                peek: horizontal && offset > 0 ? (-1 as const) : (1 as const),
                gesture: { ...gesture, lastX: x, lastAt: at, velocity, horizontal },
            };
        },
        ReleasedPointer: ($, { pointerId, x, at }) => {
            const model = $.model;
            const gesture = model.gesture;
            if (gesture === null || gesture.pointerId !== pointerId) return model;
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
            const next: GalleryModel = { ...model, gesture: null };
            if (committed) {
                const direction = Math.abs(offset) > 80 ? offset : velocity;
                return beginExit(
                    next,
                    deckFor(model, $.queries.photos),
                    direction > 0 ? -1 : 1,
                    true,
                );
            }
            return model.reducedMotion
                ? centered(next)
                : { ...next, phase: "snapping" as const, peek: 1 as const };
        },
        CanceledPointer: ($, { pointerId }) => {
            const model = $.model;
            if (model.gesture?.pointerId !== pointerId) return model;
            const next: GalleryModel = {
                ...model,
                gesture: null,
                phase: "snapping",
                peek: 1,
            };
            return model.reducedMotion ? centered(next) : next;
        },
        PressedArrow: ($, { delta }) =>
            $.model.gesture !== null
                ? $.model
                : beginExit($.model, deckFor($.model, $.queries.photos), delta, true),
        AutoAdvanced: ($, { pauseNonce }) => {
            const model = $.model;
            if (
                pauseNonce !== model.pauseNonce ||
                !model.visible ||
                !model.documentVisible ||
                model.reducedMotion ||
                model.phase !== "idle"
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
                : $.evolve({ failedKeys: [...$.model.failedKeys, key] }),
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
                (model.phase === "snapping" || model.phase === "exiting") &&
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
                            Effect.as(GalleryMessage.AutoAdvanced({ pauseNonce })),
                        ),
                    ).pipe(Stream.forever),
                ),
        ];
    },
    view: galleryView,
});

/**
 * The photo gallery at one placement. Render one instance per placement, each under its own
 * key; instances under one provided `PortfolioHttp` share each tag's fetch and its one-minute
 * refresh, so both life placements cost one request. Without photos the server renders the
 * empty state. A server render that fetches photos shows them in fetched order, and each
 * placement shuffles its deck in the browser after hydration.
 */
export const Gallery = GalleryNoDeps.pipe(Component.provide(ListPhotos.layer));
