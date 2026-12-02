import { Mount } from "@effect/ui";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { GalleryMessage } from "./model.ts";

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
