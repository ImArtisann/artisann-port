import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Drag distance (px) or velocity (px/s) that commits a swipe instead of snapping back. */
export const SWIPE_OFFSET_PX = 80;

export const SWIPE_VELOCITY_PX_S = 400;

/** A velocity-only flick must still travel this far (px); a fast twitch is not a swipe. */
export const SWIPE_FLICK_MIN_PX = 30;

/** Clearance (px) past the viewport edge where a committed swipe ends. */
export const EXIT_MARGIN_PX = 24;

/** Spring driving the exit animation. */
export const EXIT_SPRING = { type: "spring", stiffness: 400, damping: 40 } as const;

/** Spring returning a canceled drag to center. */
export const SNAP_BACK_SPRING = { type: "spring", stiffness: 600, damping: 30 } as const;

/** Drag resistance while pulling a card. */
export const DRAG_ELASTIC = 0.7;

/** Drag distance (px) mapped to the full rotation range. */
export const DRAG_ROTATE_RANGE_PX = 200;

/** Rotation (deg) applied at the edge of the drag range. */
export const DRAG_ROTATE_DEG = 15;

/** Rotation (deg) of the LIKE / SKIP stamps on the card. */
export const STAMP_ROTATE_DEG = 12;

/** Which way a card leaves the deck: right hearts, left skips. */
export const SwipeDirection = Schema.Literals(["left", "right"]);

export type SwipeDirection = typeof SwipeDirection.Type;

/**
 * What each direction does to the card: its stamp, the sign of its turn and travel, and the x of
 * the viewport edge it leaves through.
 */
export const SWIPES = {
    right: { stamp: "like", sign: 1, exitEdgeX: (viewportWidth: number) => viewportWidth },
    left: { stamp: "skip", sign: -1, exitEdgeX: () => 0 },
} as const satisfies Record<
    SwipeDirection,
    {
        readonly stamp: string;
        readonly sign: 1 | -1;
        readonly exitEdgeX: (viewportWidth: number) => number;
    }
>;

/** A released drag: how far the card moved from center (px) and how fast it moved (px/s). */
export interface DragRelease {
    readonly offsetPx: number;
    readonly velocityPxS: number;
}

/**
 * Direction a drag commits to; none when it should snap back. Distance wins
 * over velocity when both clear their threshold; velocity alone needs a real flick.
 */
export const commitDirection = ({
    offsetPx,
    velocityPxS,
}: DragRelease): Option.Option<SwipeDirection> => {
    const byDistance = Math.abs(offsetPx) > SWIPE_OFFSET_PX;

    const byVelocity =
        Math.abs(offsetPx) >= SWIPE_FLICK_MIN_PX && Math.abs(velocityPxS) > SWIPE_VELOCITY_PX_S;

    if (!byDistance && !byVelocity) return Option.none();

    return Option.some((byDistance ? offsetPx : velocityPxS) > 0 ? "right" : "left");
};

/** The card's untranslated box on screen (px): the x of its center, its width and its height. */
export interface CardBox {
    readonly centerX: number;
    readonly width: number;
    readonly height: number;
}

/**
 * Horizontal translation that carries the rotated card's center past the viewport edge it leaves
 * through by its half-extent and a margin, so none of it stays on screen. Rotation about the
 * card's center widens its horizontal half-extent to (w·cos θ + h·sin θ) / 2.
 */
export const exitTranslation = (
    direction: SwipeDirection,
    card: CardBox,
    viewportWidth: number,
): number => {
    const angle = (DRAG_ROTATE_DEG * Math.PI) / 180;
    const { sign, exitEdgeX } = SWIPES[direction];

    const halfExtent =
        (card.width * Math.cos(angle) + card.height * Math.sin(angle)) / 2 + EXIT_MARGIN_PX;

    return exitEdgeX(viewportWidth) + sign * halfExtent - card.centerX;
};
