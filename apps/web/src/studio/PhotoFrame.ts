import { Mount } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import { type Photo, PhotoTag } from "@artisann-port/presence/photos";
import { PortfolioApi } from "./content.ts";

function paint(context: CanvasRenderingContext2D, image: HTMLImageElement) {
    const { width, height } = context.canvas;
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const w = image.naturalWidth * scale;
    const h = image.naturalHeight * scale;
    context.clearRect(0, 0, width, height);
    context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
}

type Step = -1 | 1;

type ViewerEvent = "open" | "dismiss";

const photoLabels: Record<PhotoTag, string> = { life: "Personal photo", cats: "Cat photo" };

interface Navigation {
    hold: (pressed: boolean) => void;
    move: (step: Step) => void;
    activate: () => void;
}

function gestures(target: HTMLElement, { hold, move, activate }: Navigation, signal: AbortSignal) {
    let pointer = -1;
    let x = 0;
    let y = 0;
    let dragged = false;

    target.addEventListener(
        "pointerdown",
        (event) => {
            if (!event.isPrimary || event.button !== 0) {
                return;
            }

            pointer = event.pointerId;
            x = event.clientX;
            y = event.clientY;
            dragged = false;
            hold(true);
            target.setPointerCapture(pointer);
        },
        { signal },
    );
    target.addEventListener(
        "pointermove",
        (event) => {
            if (event.pointerId !== pointer) {
                return;
            }

            const dx = event.clientX - x;

            if (Math.abs(dx) > 7) {
                dragged = true;
            }

            if (dragged) {
                target.style.setProperty("--drag", `${dx}px`);
            }
        },
        { signal },
    );
    target.addEventListener(
        "pointerup",
        (event) => {
            if (event.pointerId !== pointer) {
                return;
            }

            const dx = event.clientX - x;
            const dy = event.clientY - y;
            pointer = -1;
            target.style.removeProperty("--drag");
            hold(false);

            if (Math.abs(dx) >= 32 && Math.abs(dx) > Math.abs(dy)) {
                dragged = true;
                move(dx < 0 ? 1 : -1);
            }
        },
        { signal },
    );

    const cancel = (event: PointerEvent) => {
        if (event.pointerId !== pointer) {
            return;
        }

        pointer = -1;
        target.style.removeProperty("--drag");
        hold(false);
    };

    target.addEventListener("pointercancel", cancel, { signal });
    target.addEventListener("lostpointercapture", cancel, { signal });
    target.addEventListener(
        "click",
        (event) => {
            if (!dragged || event.detail === 0) {
                activate();
            }
        },
        { signal },
    );
    target.addEventListener(
        "keydown",
        (event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                move(event.key === "ArrowLeft" ? -1 : 1);
            }
        },
        { signal },
    );
}

function rotate(
    root: HTMLElement,
    photos: Photo[],
    emit: (event: ViewerEvent) => void,
    tag: PhotoTag,
) {
    const frame = root.querySelector("button");
    const viewer = root.querySelector("dialog");
    const canvas = document.createElement("canvas");
    canvas.width = 20;
    canvas.height = 16;
    const context = canvas.getContext("2d");

    if (frame === null || viewer === null || context === null) {
        throw new Error("Missing shelf frame");
    }

    const controller = new AbortController();
    const { signal } = controller;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const hover = matchMedia("(hover: hover)");
    let timer = 0;
    let index = 0;
    let pressed = false;
    let pending = Option.none<HTMLImageElement>();

    const cancelLoad = () => {
        clearTimeout(timer);
        const image = Option.getOrUndefined(pending);
        pending = Option.none();
        image?.removeAttribute("src");
    };

    const schedule = () => {
        clearTimeout(timer);

        if (pressed || photos.length < 2 || reduced.matches || document.hidden) {
            return;
        }

        timer = window.setTimeout(() => {
            if (
                !viewer.open &&
                (frame.matches(":focus-visible") || (hover.matches && frame.matches(":hover")))
            ) {
                schedule();
            } else {
                load((index + 1) % photos.length, 1);
            }
        }, 2500);
    };

    // Keep index on the visible photo until a replacement arrives, including during slow loads.
    const load = (next: number, direction: Step) => {
        cancelLoad();
        const photo = photos[next];

        if (photo === undefined) {
            return;
        }

        const image = new Image();
        image.className = "original";
        image.alt = photoLabels[tag];
        image.draggable = false;
        image.referrerPolicy = "no-referrer";
        pending = Option.some(image);
        image.onload = () => {
            if (!Option.contains(pending, image)) {
                return;
            }

            pending = Option.none();
            index = next;
            paint(context, image);
            viewer.replaceChildren(image);

            if (!canvas.isConnected) {
                frame.append(canvas);
            }

            schedule();
        };

        const skip = () => {
            if (!Option.contains(pending, image)) {
                return;
            }

            cancelLoad();
            photos.splice(next, 1);

            if (photos.length === 0) {
                return;
            }

            if (next < index) {
                index--;
            }

            load((next + (direction < 0 ? -1 : 0) + photos.length) % photos.length, direction);
        };

        image.onerror = skip;
        timer = window.setTimeout(skip, 10_000);
        image.src = photo.url;
    };

    const move = (direction: Step) => {
        if (pressed || photos.length < 2) {
            return;
        }

        load((index + direction + photos.length) % photos.length, direction);
    };

    const hold = (down: boolean) => {
        pressed = down;

        if (down) {
            cancelLoad();
        } else {
            schedule();
        }
    };

    const resume = () => {
        if (Option.isNone(pending)) {
            schedule();
        }
    };

    document.addEventListener("visibilitychange", resume, { signal });
    reduced.addEventListener("change", resume, { signal });
    gestures(
        frame,
        {
            hold,
            move,
            activate: () => {
                resume();
                emit("open");
            },
        },
        signal,
    );
    gestures(viewer, { hold, move, activate: () => emit("dismiss") }, signal);
    load(0, 1);

    return () => {
        controller.abort();
        cancelLoad();
        canvas.remove();
        viewer.replaceChildren();
    };
}

const Slideshow = Mount.makeStream(
    "Shelf.slideshow",
    { args: { tag: PhotoTag } },
    (node: HTMLElement, { tag }) =>
        Stream.callback<ViewerEvent, never, PortfolioApi>(
            Effect.fnUntraced(function* (queue) {
                const api = yield* PortfolioApi;

                const photos = yield* api.photos(tag).pipe(
                    Effect.flatMap(Random.shuffle),
                    Effect.catch((error) =>
                        Effect.logWarning("Could not load shelf photos", tag, error).pipe(
                            Effect.as([]),
                        ),
                    ),
                );

                if (photos.length === 0) {
                    return;
                }

                yield* Effect.acquireRelease(
                    Effect.sync(() =>
                        rotate(node, photos, (event) => Queue.offerUnsafe(queue, event), tag),
                    ),
                    (stop) => Effect.sync(stop),
                );
            }),
        ),
);

/** @internal */
export function PhotoFrame<M>(
    h: Html.H<M>,
    tag: PhotoTag,
    { active, open, dismiss }: { active: boolean; open: M; dismiss: M },
) {
    const label = photoLabels[tag];

    return h.div
        .key(tag)
        .class("gallery")
        .onMount(Mount.map(Slideshow({ tag }), (event) => (event === "open" ? open : dismiss)))
        .children(
            h.button
                .class("photo-frame", tag)
                .attrs({ "aria-label": label, "aria-haspopup": "dialog" }),
            h.dialog
                .class("enlarged", "photo-viewer")
                .modal(active)
                .attr("aria-label", label)
                .on("cancel", dismiss)
                .on("keydown", ({ key }) => (key === "Enter" || key === " " ? dismiss : undefined)),
        );
}
