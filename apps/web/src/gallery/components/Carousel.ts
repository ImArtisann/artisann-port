import type { Html } from "@effect/ui/html";
import { Option, Schema } from "effect";

import { type Direction, GalleryMessage } from "../model.ts";

/** The keys that advance the carousel, and which way each one goes. */
const ARROW_DELTAS: ReadonlyMap<string, Direction> = new Map([
    ["ArrowLeft", -1],
    ["ArrowRight", 1],
]);

/** A touch pointer has no hover, so its enter and leave never pause the rotation. */
const unlessTouch =
    (message: GalleryMessage) =>
    ({ pointerType }: { readonly pointerType: string }) =>
        Schema.is(Schema.Literal("touch"))(pointerType) ? undefined : message;

/** Makes a div the keyboard- and pointer-aware carousel: arrows advance, hover and focus pause. */
export const Carousel = <
    B extends Html.Element<GalleryMessage, unknown, Html.EventsOf<"div">, HTMLDivElement, "div">,
>(
    builder: B,
): B =>
    builder
        .on("pointerenter", unlessTouch(GalleryMessage.EnteredCarousel()))
        .on("pointerleave", unlessTouch(GalleryMessage.LeftCarousel()))
        .on("focus", GalleryMessage.FocusedCarousel())
        .on("blur", GalleryMessage.BlurredCarousel())
        .attrs({ tabindex: "0", "aria-keyshortcuts": "ArrowLeft ArrowRight" })
        .on(
            "keydown",
            ({ key }) =>
                Option.getOrUndefined(
                    Option.map(Option.fromUndefinedOr(ARROW_DELTAS.get(key)), (delta) =>
                        GalleryMessage.PressedArrow({ delta }),
                    ),
                ),
            { preventDefault: true },
        );
