import { Mount } from "@effect/ui";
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

/** Keys pressed on these controls do what the control does, never swipe. */
const CONTROLS = "button,a,input,textarea,select,[contenteditable]";

/** The keys that swipe the card on top. */
const DeckKey = Schema.Literals(["ArrowLeft", "ArrowRight", "Enter"]);

const KEY_SWIPES = {
    ArrowLeft: "left",
    ArrowRight: "right",
    Enter: "right",
} satisfies Record<typeof DeckKey.Type, SwipeDirection>;

export interface SwipeKey {
    readonly key: string;
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    /** Whether the key was pressed inside a control, which keeps the key. */
    readonly onControl: boolean;
}

/** The swipe a document key press asks for; none for a key the deck leaves alone. */
export const swipeForKey = (press: SwipeKey): Option.Option<SwipeDirection> =>
    press.altKey || press.ctrlKey || press.metaKey || press.onControl
        ? Option.none()
        : Option.map(Schema.decodeUnknownOption(DeckKey)(press.key), (key) => KEY_SWIPES[key]);

const onControl = (event: Event) =>
    Option.exists(
        Option.filter(
            Option.fromNullishOr(event.target),
            (target): target is Element => "closest" in target,
        ),
        (element) => element.closest(CONTROLS) !== null,
    );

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
            let pointer = Option.none<number>();
            let startX = 0;
            let startY = 0;
            let lastX = 0;
            let lastTime = 0;
            let velocity = 0;
            let horizontal = false;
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

            const isPointer = (event: PointerEvent) => Option.contains(pointer, event.pointerId);

            const down = (event: PointerEvent) => {
                if (card.dataset.exiting === "true" || event.button !== 0 || Option.isSome(pointer))
                    return;

                if (onControl(event)) return;

                stopSnap();
                pointer = Option.some(event.pointerId);
                startX = lastX = event.clientX;
                startY = event.clientY;
                lastTime = event.timeStamp;
                velocity = 0;
                horizontal = false;
                card.setPointerCapture(event.pointerId);
            };

            const move = (event: PointerEvent) => {
                if (!isPointer(event) || card.dataset.exiting === "true") return;

                const dx = event.clientX - startX;
                const dy = event.clientY - startY;

                if (!horizontal && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
                    pointer = Option.none();
                    paint(0);

                    return;
                }

                horizontal ||= Math.abs(dx) > 5;

                if (!horizontal) return;

                const elapsed = event.timeStamp - lastTime;

                if (elapsed > 0) velocity = ((event.clientX - lastX) / elapsed) * 1000;

                lastX = event.clientX;
                lastTime = event.timeStamp;
                paint(preference.matches ? 0 : dx * DRAG_ELASTIC);
            };

            const release = (event: PointerEvent) => {
                if (!isPointer(event)) return;

                pointer = Option.none();

                if (card.dataset.exiting === "true") return;

                const direction =
                    event.type !== "pointerup" || !horizontal
                        ? Option.none<SwipeDirection>()
                        : commitDirection({
                              offsetPx: event.clientX - startX,
                              velocityPxS: event.timeStamp - lastTime > 100 ? 0 : velocity,
                          });

                Option.match(direction, {
                    onSome: (committed) => {
                        card.dataset.exiting = "true";
                        Queue.offerUnsafe(queue, committed);
                    },
                    onNone: () => {
                        if (preference.matches) {
                            paint(0);

                            return;
                        }

                        snap = Option.some(
                            animate((lastX - startX) * DRAG_ELASTIC, 0, {
                                ...SNAP_BACK_SPRING,
                                onUpdate: paint,
                            }),
                        );
                    },
                });
            };

            const key = (event: KeyboardEvent) =>
                Option.map(
                    swipeForKey({
                        key: event.key,
                        altKey: event.altKey,
                        ctrlKey: event.ctrlKey,
                        metaKey: event.metaKey,
                        onControl: onControl(event),
                    }),
                    (direction) => {
                        event.preventDefault();
                        Queue.offerUnsafe(queue, direction);
                    },
                );

            yield* Effect.acquireRelease(
                Effect.sync(() => {
                    card.addEventListener("pointerdown", down);
                    card.addEventListener("pointermove", move);
                    card.addEventListener("pointerup", release);
                    card.addEventListener("pointercancel", release);
                    card.addEventListener("lostpointercapture", release);
                    card.addEventListener("cats:exit", stopSnap);
                    document.addEventListener("keydown", key);
                }),
                () =>
                    Effect.sync(() => {
                        stopSnap();
                        card.removeEventListener("pointerdown", down);
                        card.removeEventListener("pointermove", move);
                        card.removeEventListener("pointerup", release);
                        card.removeEventListener("pointercancel", release);
                        card.removeEventListener("lostpointercapture", release);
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
        // A host with no document, such as a test host, has no card to move: it leaves at once.
        const page = Option.fromNullishOr(globalThis.document);

        const current = Option.flatMap(page, (dom) =>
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

        // The rect includes the live drag; rotation keeps the center, so only translation moves it.
        const rect = card.getBoundingClientRect();
        const transform = getComputedStyle(card).transform;
        const dragged = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;

        const x = exitTranslation(
            direction,
            {
                centerX: rect.left + rect.width / 2 - dragged,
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
