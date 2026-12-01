import { Mount } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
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
    type SwipeDirection,
} from "./deck-config.ts";

/** Keys pressed on these controls do what the control does, never swipe. */
const CONTROLS = "button,a,input,textarea,select,[contenteditable]";

export interface SwipeKey {
    readonly key: string;
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    /** Whether the key was pressed inside a control, which keeps the key. */
    readonly onControl: boolean;
}

/** The swipe a document key press asks for, or `null` for a key the deck leaves alone. */
export const swipeForKey = (press: SwipeKey): SwipeDirection | null => {
    if (press.altKey || press.ctrlKey || press.metaKey || press.onControl) return null;
    return press.key === "ArrowLeft"
        ? "left"
        : press.key === "ArrowRight" || press.key === "Enter"
          ? "right"
          : null;
};

/**
 * Drags and arrow keys on the current card. The key listener lives here, on the card's document,
 * rather than in `HtmlSubscription.onDocument`, whose payload has no event target to skip keys
 * pressed on a focused control.
 */
export const DeckGestures = Mount.makeStream("DeckGestures", {}, (card: HTMLElement) =>
    Stream.callback<SwipeDirection>((queue) =>
        Effect.gen(function* () {
            const document = card.ownerDocument;
            const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
            const like = card.querySelector<HTMLElement>("[data-stamp='like']");
            const skip = card.querySelector<HTMLElement>("[data-stamp='skip']");
            let pointer: number | null = null;
            let startX = 0;
            let startY = 0;
            let lastX = 0;
            let lastTime = 0;
            let velocity = 0;
            let horizontal = false;
            let snap: AnimationPlaybackControlsWithThen | undefined;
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
            const down = (event: PointerEvent) => {
                if (card.dataset.exiting === "true" || event.button !== 0 || pointer !== null)
                    return;
                if (event.target instanceof Element && event.target.closest(CONTROLS)) return;
                snap?.stop();
                pointer = event.pointerId;
                startX = lastX = event.clientX;
                startY = event.clientY;
                lastTime = event.timeStamp;
                velocity = 0;
                horizontal = false;
                card.setPointerCapture(event.pointerId);
            };
            const move = (event: PointerEvent) => {
                if (pointer !== event.pointerId || card.dataset.exiting === "true") return;
                const dx = event.clientX - startX;
                const dy = event.clientY - startY;
                if (!horizontal && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
                    pointer = null;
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
                if (pointer !== event.pointerId) return;
                pointer = null;
                if (card.dataset.exiting === "true") return;
                const direction =
                    event.type !== "pointerup" || !horizontal
                        ? null
                        : commitDirection(
                              event.clientX - startX,
                              event.timeStamp - lastTime > 100 ? 0 : velocity,
                          );
                if (direction !== null) {
                    card.dataset.exiting = "true";
                    Queue.offerUnsafe(queue, direction);
                } else if (preference.matches) paint(0);
                else {
                    const origin = (lastX - startX) * DRAG_ELASTIC;
                    snap = animate(origin, 0, { ...SNAP_BACK_SPRING, onUpdate: paint });
                }
            };
            const key = (event: KeyboardEvent) => {
                const direction = swipeForKey({
                    key: event.key,
                    altKey: event.altKey,
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                    onControl:
                        event.target instanceof Element && event.target.closest(CONTROLS) !== null,
                });
                if (direction === null) return;
                event.preventDefault();
                Queue.offerUnsafe(queue, direction);
            };
            const stopSnap = () => snap?.stop();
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
                        snap?.stop();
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
        const card = document.querySelector<HTMLElement>("[data-deck-current]");
        const behind = document.querySelector<HTMLElement>("[data-deck-next]");
        if (card === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            resume(Effect.void);
            return;
        }
        card.dataset.exiting = "true";
        card.dispatchEvent(new Event("cats:exit"));
        // The rect includes the live drag; rotation keeps the center, so only translation moves it.
        const rect = card.getBoundingClientRect();
        const transform = getComputedStyle(card).transform;
        const dragged = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;
        const x = exitTranslation(
            direction,
            rect.left + rect.width / 2 - dragged,
            card.offsetWidth,
            card.offsetHeight,
            document.documentElement.clientWidth,
        );
        const rotation = direction === "right" ? DRAG_ROTATE_DEG : -DRAG_ROTATE_DEG;
        const stamp = card.querySelector<HTMLElement>(
            `[data-stamp='${direction === "right" ? "like" : "skip"}']`,
        );
        if (stamp !== null) stamp.style.opacity = "1";
        const exit = animate(
            card,
            { transform: `translateX(${x}px) rotate(${rotation}deg)` },
            EXIT_SPRING,
        );
        const promotion =
            behind === null ? undefined : animate(behind, { transform: "scale(1)" }, EXIT_SPRING);
        void exit.then(() => resume(Effect.void));
        return Effect.sync(() => {
            exit.stop();
            promotion?.stop();
        });
    });
