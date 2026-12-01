import { HeartCount } from "#components/HeartCount";
import { photoPagePath, type DeckPhoto } from "#domain/Contracts";
import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import * as Option from "effect/Option";
import { TrackSwipes } from "../gestures.ts";
import { STAMP_ROTATE_DEG, type SwipeDirection } from "../swipe.ts";

/** What the deck reports: a photo that failed to load, and a swipe from a drag or a key. */
export interface DeckMessages<M> {
    readonly failedImage: (key: string) => M;
    readonly swiped: (direction: SwipeDirection) => M;
}

const CardFace = <M>(
    h: Html.H<M>,
    photo: DeckPhoto,
    failed: boolean,
    eager: boolean,
    messages: DeckMessages<M>,
) =>
    failed
        ? h.div
              .class("bg-card text-pass flex size-full items-center justify-center")
              .children(h.p.class("text-sm").children("Photo unavailable"))
        : h.img
              .attrs({
                  src: photo.url,
                  alt: "A cat",
                  loading: eager ? "eager" : "lazy",
                  decoding: "async",
                  draggable: "false",
                  class: "size-full object-cover select-none",
              })
              .on("error", messages.failedImage(photo.key));

const Stamp = <M>(h: Html.H<M>, stamp: "like" | "skip") =>
    h.span
        .attrs({
            "data-stamp": stamp,
            "aria-hidden": "true",
            style: `opacity: 0; transform: rotate(${stamp === "like" ? STAMP_ROTATE_DEG : -STAMP_ROTATE_DEG}deg)`,
            class:
                stamp === "like"
                    ? "border-heart text-heart pointer-events-none absolute top-5 left-4 rounded-lg border-4 px-3 py-1 text-4xl font-black tracking-widest uppercase"
                    : "border-pass text-pass pointer-events-none absolute top-5 right-4 rounded-lg border-4 px-3 py-1 text-4xl font-black tracking-widest uppercase",
        })
        .children(stamp === "like" ? "LIKE" : "SKIP");

/**
 * The card on top of the deck, which tracks drags and arrow keys, and the next card behind it.
 * Both are keyed by the turn, so every turn mounts fresh cards.
 */
export const Deck = <M>(
    h: Html.H<M>,
    deck: {
        readonly photo: DeckPhoto;
        readonly next: Option.Option<DeckPhoto>;
        readonly turn: number;
        readonly failedImages: ReadonlyArray<string>;
    },
    messages: DeckMessages<M>,
) =>
    h.div
        .attrs({
            role: "group",
            "aria-label": "Cat photo deck",
            class: "relative aspect-4/5 max-h-full w-full max-w-md",
        })
        .children(
            Option.match(deck.next, {
                onNone: () => null,
                onSome: (next) =>
                    h.div
                        .key(`next-${next.key}-${deck.turn}`)
                        .attrs({
                            "data-deck-next": "",
                            "aria-hidden": "true",
                            class: "border-line bg-card absolute inset-0 scale-95 overflow-hidden rounded-3xl border",
                        })
                        .children(
                            CardFace(
                                h,
                                next,
                                deck.failedImages.includes(next.key),
                                false,
                                messages,
                            ),
                        ),
            }),
            h.div
                .key(`current-${deck.photo.key}-${deck.turn}`)
                .attrs({
                    "data-deck-current": "",
                    class: "border-line bg-card absolute inset-0 cursor-grab touch-pan-y overflow-hidden rounded-3xl border shadow-xl active:cursor-grabbing",
                    style: "will-change: transform",
                })
                .onMount(TrackSwipes().pipe(Mount.map(messages.swiped)))
                .children(
                    CardFace(
                        h,
                        deck.photo,
                        deck.failedImages.includes(deck.photo.key),
                        true,
                        messages,
                    ),
                    h.div.class(
                        "pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-linear-to-t from-black/60 to-transparent",
                    ),
                    h.div
                        .class("pointer-events-none absolute bottom-3 left-3")
                        .children(HeartCount(h, deck.photo.likes)),
                    Option.match(photoPagePath(deck.photo.key), {
                        onNone: () => null,
                        onSome: (path) =>
                            h.a
                                .attrs({
                                    href: path,
                                    class: "bg-card/90 text-ink focus-visible:ring-heart absolute right-3 bottom-3 rounded-full px-3 py-1 text-sm font-semibold focus-visible:ring-2 focus-visible:outline-hidden",
                                })
                                .children("Comments"),
                    }),
                    Stamp(h, "like"),
                    Stamp(h, "skip"),
                ),
        );
