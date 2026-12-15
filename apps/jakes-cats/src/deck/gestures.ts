import { Mount } from "effect/ui";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { animate, type AnimationPlaybackControlsWithThen } from "motion";
import {
    commitDirection,
    DRAG_ELASTIC,
    DRAG_ROTATE_DEG,
    DRAG_ROTATE_RANGE_PX,
    EXIT_SPRING,
    exitTranslation,
    SNAP_BACK_SPRING,
    SWIPE_OFFSET_PX,
    SWIPES,
    type SwipeDirection,
} from "./swipe.ts";

/** Vertical travel past which a press that has not yet moved sideways becomes a page scroll. */
const SCROLL_INTENT_PX = 8;

/** Sideways travel past which a press drags the card. */
const DRAG_INTENT_PX = 5;

/** A release this long after the last move has stopped, so its old velocity cannot fling. */
const STALE_VELOCITY_MS = 100;

/** One pointer's drag of the card, from press to release. */
interface Drag {
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    lastX: number;
    lastTime: number;
    velocityPxS: number;
    horizontal: boolean;
}

/** The keys that swipe the card on top. */
const DeckKey = Schema.Literals(["ArrowLeft", "ArrowRight", "Enter"]);

const KEY_SWIPES = {
    ArrowLeft: "left",
    ArrowRight: "right",
    Enter: "right",
} satisfies Record<typeof DeckKey.Type, SwipeDirection>;

/** The fields of a document `KeyboardEvent` that decide whether it swipes. */
export type SwipeKey = Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "target">;

/** Whether the event happened inside a control, which keeps keys and presses for itself. */
const onControl = ({ target }: Pick<Event, "target">) =>
    Option.exists(
        Option.filter(
            Option.fromNullishOr(target),
            (candidate): candidate is Element => "closest" in candidate,
        ),
        (element) => element.closest("button,a,input,textarea,select,[contenteditable]") !== null,
    );

/**
 * The swipe a document key press asks for; none for a key the deck leaves alone: a shortcut with
 * a modifier, a key pressed on a control, or any other key.
 */
export const swipeForKey = (press: SwipeKey): Option.Option<SwipeDirection> =>
    press.altKey || press.ctrlKey || press.metaKey || onControl(press)
        ? Option.none()
        : Option.map(Schema.decodeUnknownOption(DeckKey)(press.key), (key) => KEY_SWIPES[key]);

/**
 * Drags and arrow keys on the current card. The key listener lives here, on the card's document,
 * rather than in `HtmlSubscription.onDocument`, whose payload has no event target to skip keys
 * pressed on a focused control.
 */
export const TrackSwipes = Mount.makeStream("TrackSwipes", {}, (card: HTMLElement) =>
    Stream.callback<SwipeDirection>((queue) =>
        Effect.gen(function* () {
            const document = card.ownerDocument;
            const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
            const like = card.querySelector<HTMLElement>(`[data-stamp='${SWIPES.right.stamp}']`);
            const skip = card.querySelector<HTMLElement>(`[data-stamp='${SWIPES.left.stamp}']`);
            let drag = Option.none<Drag>();
            let snap = Option.none<AnimationPlaybackControlsWithThen>();

            const paint = (x: number) => {
                const rotation = preference.matches
                    ? 0
                    : Math.max(
                          -DRAG_ROTATE_DEG,
                          Math.min(DRAG_ROTATE_DEG, (x / DRAG_ROTATE_RANGE_PX) * DRAG_ROTATE_DEG),
                      );

                card.style.transform = `translateX(${x}px) rotate(${rotation}deg)`;

                if (like !== null)
                    like.style.opacity = String(Math.min(1, Math.max(0, x / SWIPE_OFFSET_PX)));

                if (skip !== null)
                    skip.style.opacity = String(Math.min(1, Math.max(0, -x / SWIPE_OFFSET_PX)));
            };

            const stopSnap = () => Option.map(snap, (running) => running.stop());

            const down = (event: PointerEvent) => {
                if (card.dataset.exiting === "true" || event.button !== 0 || Option.isSome(drag))
                    return;

                if (onControl(event)) return;

                stopSnap();
                drag = Option.some({
                    pointerId: event.pointerId,
                    startX: event.clientX,
                    startY: event.clientY,
                    lastX: event.clientX,
                    lastTime: event.timeStamp,
                    velocityPxS: 0,
                    horizontal: false,
                });
                card.setPointerCapture(event.pointerId);
            };

            const move = (event: PointerEvent) => {
                const held = Option.getOrNull(drag);

                if (held?.pointerId !== event.pointerId || card.dataset.exiting === "true") return;

                const dx = event.clientX - held.startX;
                const dy = event.clientY - held.startY;

                if (
                    !held.horizontal &&
                    Math.abs(dy) > Math.abs(dx) &&
                    Math.abs(dy) > SCROLL_INTENT_PX
                ) {
                    drag = Option.none();
                    paint(0);

                    return;
                }

                held.horizontal ||= Math.abs(dx) > DRAG_INTENT_PX;

                if (!held.horizontal) return;

                const elapsed = event.timeStamp - held.lastTime;

                if (elapsed > 0) held.velocityPxS = ((event.clientX - held.lastX) / elapsed) * 1000;

                held.lastX = event.clientX;
                held.lastTime = event.timeStamp;
                paint(preference.matches ? 0 : dx * DRAG_ELASTIC);
            };

            /** Ends this pointer's drag; none when it holds no drag or the card is already leaving. */
            const endDrag = (event: PointerEvent): Option.Option<Drag> => {
                const ended = Option.filter(drag, (held) => held.pointerId === event.pointerId);

                if (Option.isSome(ended)) drag = Option.none();

                return card.dataset.exiting === "true" ? Option.none() : ended;
            };

            const snapBack = (ended: Drag) => {
                if (preference.matches) {
                    paint(0);

                    return;
                }

                snap = Option.some(
                    animate((ended.lastX - ended.startX) * DRAG_ELASTIC, 0, {
                        ...SNAP_BACK_SPRING,
                        onUpdate: paint,
                    }),
                );
            };

            const release = (event: PointerEvent) => {
                const held = endDrag(event);

                if (Option.isNone(held)) return;

                const ended = held.value;

                const direction = ended.horizontal
                    ? commitDirection({
                          offsetPx: event.clientX - ended.startX,
                          velocityPxS:
                              event.timeStamp - ended.lastTime > STALE_VELOCITY_MS
                                  ? 0
                                  : ended.velocityPxS,
                      })
                    : Option.none<SwipeDirection>();

                Option.match(direction, {
                    onSome: (committed) => {
                        card.dataset.exiting = "true";
                        Queue.offerUnsafe(queue, committed);
                    },
                    onNone: () => snapBack(ended),
                });
            };

            const cancel = (event: PointerEvent) => Option.map(endDrag(event), snapBack);

            const key = (event: KeyboardEvent) =>
                Option.map(swipeForKey(event), (direction) => {
                    event.preventDefault();
                    Queue.offerUnsafe(queue, direction);
                });

            yield* Effect.acquireRelease(
                Effect.sync(() => {
                    card.addEventListener("pointerdown", down);
                    card.addEventListener("pointermove", move);
                    card.addEventListener("pointerup", release);
                    card.addEventListener("pointercancel", cancel);
                    card.addEventListener("lostpointercapture", cancel);
                    card.addEventListener("cats:exit", stopSnap);
                    document.addEventListener("keydown", key);
                }),
                () =>
                    Effect.sync(() => {
                        stopSnap();
                        card.removeEventListener("pointerdown", down);
                        card.removeEventListener("pointermove", move);
                        card.removeEventListener("pointerup", release);
                        card.removeEventListener("pointercancel", cancel);
                        card.removeEventListener("lostpointercapture", cancel);
                        card.removeEventListener("cats:exit", stopSnap);
                        document.removeEventListener("keydown", key);
                    }),
            );
        }),
    ),
);

/** Animates the current card off the deck; completes at once when motion is reduced. */
export const exitCard = (direction: SwipeDirection): Effect.Effect<void> =>
    Effect.callback<void>((resume) => {
        const current = Option.flatMap(Option.fromNullishOr(globalThis.document), (dom) =>
            Option.fromNullishOr(dom.querySelector<HTMLElement>("[data-deck-current]")),
        );

        if (
            Option.isNone(current) ||
            window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
            resume(Effect.void);

            return;
        }

        const card = current.value;

        card.dataset.exiting = "true";
        card.dispatchEvent(new Event("cats:exit"));

        const rect = card.getBoundingClientRect();
        const transform = getComputedStyle(card).transform;
        const liveDragX = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;

        const x = exitTranslation(
            direction,
            {
                centerX: rect.left + rect.width / 2 - liveDragX,
                width: card.offsetWidth,
                height: card.offsetHeight,
            },
            card.ownerDocument.documentElement.clientWidth,
        );

        const rotation = SWIPES[direction].sign * DRAG_ROTATE_DEG;

        const stamp = card.querySelector<HTMLElement>(`[data-stamp='${SWIPES[direction].stamp}']`);

        if (stamp !== null) stamp.style.opacity = "1";

        const exit = animate(
            card,
            { transform: `translateX(${x}px) rotate(${rotation}deg)` },
            EXIT_SPRING,
        );

        const behind = card.ownerDocument.querySelector<HTMLElement>("[data-deck-next]");

        const promotion =
            behind === null ? undefined : animate(behind, { transform: "scale(1)" }, EXIT_SPRING);

        void exit.then(() => resume(Effect.void));

        return Effect.sync(() => {
            exit.stop();
            promotion?.stop();
        });
    });
