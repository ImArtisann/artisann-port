import type { Html } from "@effect/ui/html";
import { FOCUS } from "./Classes.ts";

/** What a missing page or photo shows. */
export const NotFound = <M>(h: Html.H<M>) =>
    h.main
        .class(
            "mx-auto flex w-full max-w-lg flex-1 flex-col items-center gap-3 px-4 py-16 text-center",
        )
        .children(
            h.h1
                .class("font-display text-ink text-2xl font-bold")
                .children("That cat wandered off."),
            h.a
                .attrs({
                    href: "/",
                    class: `text-ink text-sm underline underline-offset-4 ${FOCUS}`,
                })
                .children("Back to the deck"),
        );
