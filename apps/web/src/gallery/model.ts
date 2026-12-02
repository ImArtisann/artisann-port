/**
 * A gallery's deck state, the messages that change it, and the pure transitions its update
 * handlers share: the top card's motion, its springs, exits and environment changes.
 */
import { keyAfter, reconcileOrder, type PhotoDeck } from "#domain/PhotoDeck";
import { UiSchema, UiStruct } from "@effect/ui";
import { Equal, Option, Schema } from "effect";

export const GalleryPlacement = Schema.Literals(["life-desktop", "life-mobile", "cats"]);

export type GalleryPlacement = typeof GalleryPlacement.Type;

const Direction = Schema.Literals([-1, 1]);

export type Direction = typeof Direction.Type;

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

/**
 * What the top card is doing: resting in place, following a pointer's gesture, springing back to
 * rest, or leaving toward `delta` before the next photo takes its place. Only a moving card has
 * an offset `x` in pixels, a `velocity` in pixels per second and a chosen neighbour (`peek`)
 * underneath; a leaving card shows the photo it leaves toward.
 */
export const Motion = Schema.TaggedUnion({
    Resting: {},
    Dragging: { gesture: Gesture, peek: Direction, x: Schema.Finite, velocity: Schema.Finite },
    Snapping: { peek: Direction, x: Schema.Finite, velocity: Schema.Finite },
    Exiting: { delta: Direction, x: Schema.Finite, velocity: Schema.Finite },
});

export type Motion = typeof Motion.Type;

/** The spring a moving card follows, and where the deck stands once the card arrives. */
interface Spring {
    readonly target: number;
    readonly stiffness: number;
    readonly damping: number;
    readonly moved: (x: number, velocity: number) => Motion;
    readonly arrived: (model: GalleryModel, deck: () => PhotoDeck) => GalleryModel;
}

/** What the card's motion means for the deck, so no handler branches on the motion itself. */
interface MotionTraits {
    readonly x: number;
    readonly velocity: number;
    readonly peek: Direction;
    readonly gesture: Option.Option<Gesture>;
    readonly spring: Option.Option<Spring>;
    /** Where the card is leaving to; a leaving card takes no new gesture or exit. */
    readonly exit: Option.Option<Direction>;
}

export const traitsOf = Motion.match({
    Resting: (): MotionTraits => ({
        x: 0,
        velocity: 0,
        peek: 1,
        gesture: Option.none(),
        spring: Option.none(),
        exit: Option.none(),
    }),
    Dragging: ({ gesture, peek, x, velocity }): MotionTraits => ({
        x,
        velocity,
        peek,
        gesture: Option.some(gesture),
        spring: Option.none(),
        exit: Option.none(),
    }),
    Snapping: ({ peek, x, velocity }): MotionTraits => ({
        x,
        velocity,
        peek,
        gesture: Option.none(),
        spring: Option.some({
            target: 0,
            stiffness: 600,
            damping: 30,
            moved: (x, velocity) => Motion.cases.Snapping.make({ peek, x, velocity }),
            arrived: (model) => centered(model),
        }),
        exit: Option.none(),
    }),
    Exiting: ({ delta, x, velocity }): MotionTraits => ({
        x,
        velocity,
        peek: delta,
        gesture: Option.none(),
        spring: Option.some({
            target: -delta * 400,
            stiffness: 400,
            damping: 40,
            moved: (x, velocity) => Motion.cases.Exiting.make({ delta, x, velocity }),
            arrived: (model, deck) => advance(model, deck(), delta),
        }),
        exit: Option.some(delta),
    }),
});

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

/** The gesture that `pointerId` is making, if any. */
export const gestureOf = (model: GalleryModel, pointerId: number): Option.Option<Gesture> =>
    Option.filter(traitsOf(model.motion).gesture, (gesture) => gesture.pointerId === pointerId);

export const centered = (model: GalleryModel): GalleryModel =>
    UiStruct.evolve(model, { motion: Motion.cases.Resting.make({}) });

const advance = (model: GalleryModel, deck: PhotoDeck, delta: Direction): GalleryModel =>
    UiStruct.evolve(centered(model), { selectedKey: keyAfter(deck, model.selectedKey, delta) });

export const reconcile = (model: GalleryModel, keys: readonly string[]): GalleryModel => {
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

export const beginExit = (
    model: GalleryModel,
    deck: PhotoDeck,
    delta: Direction,
    byUser: boolean,
): GalleryModel => {
    const { exit, x, velocity } = traitsOf(model.motion);

    if (deck.keys.length < 2 || model.shuffling || Option.isSome(exit)) return model;

    const next = UiStruct.evolve(model, {
        pauseNonce: (pauseNonce) => pauseNonce + (byUser ? 1 : 0),
    });

    return model.reducedMotion
        ? advance(next, deck, delta)
        : UiStruct.evolve(next, { motion: Motion.cases.Exiting.make({ delta, x, velocity }) });
};

/** One spring step. `deck` is read only when an exit completes and the next photo is chosen. */
export const springFrame = (
    model: GalleryModel,
    delta: number,
    deck: () => PhotoDeck,
): GalleryModel => {
    const traits = traitsOf(model.motion);

    if (Option.isNone(traits.spring)) return model;

    const { target, stiffness, damping, moved, arrived } = traits.spring.value;
    const elapsed = Math.min(32, Math.max(0, delta)) / 1_000;
    const steps = Math.max(1, Math.ceil(elapsed * 120));
    const step = elapsed / steps;
    let { x, velocity } = traits;

    for (let index = 0; index < steps; index += 1) {
        velocity += (-stiffness * (x - target) - damping * velocity) * step;
        x += velocity * step;
    }

    if (Math.abs(x - target) < 0.5 && Math.abs(velocity) < 5) return arrived(model, deck);

    return UiStruct.evolve(model, { motion: moved(x, velocity) });
};

/** Brings a deck in line with the document's visibility and the reduced-motion preference. */
export const settleEnvironment = (model: GalleryModel, deck: () => PhotoDeck): GalleryModel => {
    const { spring, gesture, peek, x } = traitsOf(model.motion);

    if (model.reducedMotion && Option.isSome(spring)) return spring.value.arrived(model, deck);

    if (Option.isNone(gesture)) return model;

    if (!model.documentVisible) return centered(model);

    if (model.reducedMotion && x !== 0)
        return UiStruct.evolve(model, {
            motion: Motion.cases.Dragging.make({ gesture: gesture.value, peek, x: 0, velocity: 0 }),
        });

    return model;
};

/** Whether the carousel is advancing on its own; it never moves under the pointer or focus. */
export const rotating = (model: GalleryModel, count: number): boolean =>
    model.documentVisible &&
    !model.reducedMotion &&
    model.visible &&
    count > 1 &&
    !model.shuffling &&
    !model.hovered &&
    !model.focused;
