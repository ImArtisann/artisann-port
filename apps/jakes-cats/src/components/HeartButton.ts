import type { DeckPhoto } from "#domain/Contracts";
import type { Html } from "@effect/ui/html";

/** The heart button, disabled once the photo is hearted, with "Hearted" below it then. */
export const HeartButton = <M>(h: Html.H<M>, photo: DeckPhoto, press: M) =>
    h.span.class("relative inline-flex").children(
        h.button
            .attrs({
                type: "button",
                "aria-label": photo.hearted ? "Hearted" : "Heart this cat",
                class: "cat-action bg-heart focus-visible:ring-ink focus-visible:ring-offset-cream flex size-14 items-center justify-center rounded-full text-white shadow-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-60",
            })
            .disabled(photo.hearted)
            .on("click", press)
            .children(
                h.svg
                    .attrs({
                        viewBox: "0 0 24 24",
                        fill: photo.hearted ? "currentColor" : "none",
                        stroke: "currentColor",
                        "stroke-width": "2.2",
                        "stroke-linecap": "round",
                        "stroke-linejoin": "round",
                        "aria-hidden": "true",
                        class: "size-6",
                    })
                    .children(
                        h.path.attr(
                            "d",
                            "M12 20.5S3.5 15 3.5 9.6A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8.5 2.6c0 5.4-8.5 10.9-8.5 10.9Z",
                        ),
                    ),
            ),
        photo.hearted &&
            h.span
                .class(
                    "text-pass absolute top-full left-1/2 mt-1 -translate-x-1/2 text-xs whitespace-nowrap",
                )
                .children("Hearted"),
    );
