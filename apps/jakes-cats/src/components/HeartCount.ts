import type { Html } from "@effect/ui/html";

/** A photo's heart count in a pill; each new count replays the pop animation. */
export const HeartCount = <M>(h: Html.H<M>, likes: number) =>
    h.span
        .class(
            "inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-3 py-1 text-sm font-semibold text-white backdrop-blur-sm",
        )
        .children(
            h.span.attrs({ "aria-hidden": "true", class: "text-heart" }).children("♥"),
            // Keyed by the count, so each new count replays the pop animation.
            h.span.key(String(likes)).class("heart-number tabular-nums").children(String(likes)),
            h.span.class("sr-only").children(likes === 1 ? "heart" : "hearts"),
        );
