import type { Html } from "@effect/ui/html";
import * as Option from "effect/Option";
import { ACTION } from "./Classes.ts";

/** A card in place of the deck or a photo: why nothing shows, and a "Try again" button if any. */
export const Panel = <M>(h: Html.H<M>, title: string, body: string, retry: Option.Option<M>) =>
    h.div
        .class(
            "border-line bg-card flex w-full max-w-md flex-col items-center gap-3 rounded-3xl border px-6 py-10 text-center",
        )
        .children(
            h.h2.class("font-display text-ink text-xl font-bold").children(title),
            h.p.class("text-pass text-sm").children(body),
            Option.match(retry, {
                onNone: () => null,
                onSome: (message) =>
                    h.button
                        .attrs({ type: "button", class: `${ACTION} self-center` })
                        .on("click", message)
                        .children("Try again"),
            }),
        );
