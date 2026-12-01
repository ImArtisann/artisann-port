import type { Html } from "@effect/ui/html";

/** A polite live region that reads out what a heart did. */
export const Announcement = <M>(h: Html.H<M>, text: string) =>
    h.p.attrs({ "aria-live": "polite", "aria-atomic": "true", class: "sr-only" }).children(text);
