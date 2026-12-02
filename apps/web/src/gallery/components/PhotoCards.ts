import { Glyph } from "#components/Icon";
import { positionOf, type PhotoDeck } from "#domain/PhotoDeck";
import type { Photo } from "@artisann-port/presence/photos";
import { ImageNotFound01Icon } from "@hugeicons-pro/core-solid-rounded";
import type { Html } from "@effect/ui/html";
import { Option } from "effect";

import { TrackSwipe } from "../gestures.ts";
import { GalleryMessage, type GalleryModel, traitsOf } from "../model.ts";

const PhotoContent = (h: Html.H<GalleryMessage>, failed: boolean, photo: Photo, alt: string) =>
    failed
        ? h.div.class("flex flex-col items-center gap-2").children(
              Glyph(h, ImageNotFound01Icon).attrs({
                  viewBox: "0 0 24 24",
                  width: "28",
                  height: "28",
                  fill: "none",
                  "aria-hidden": "true",
              }),
              h.p.class("text-image-caption text-muted-foreground").children("Photo unavailable"),
          )
        : h.img
              .attrs({
                  src: photo.url,
                  alt,
                  loading: "lazy",
                  decoding: "async",
                  draggable: "false",
              })
              .on("error", GalleryMessage.FailedImage({ key: photo.key }))
              .class("size-full rounded-xl object-cover select-none");

/**
 * The selected photo's card over the one `peek` shows next. Only the top card follows a swipe;
 * `subject` names the photos in its label.
 */
export const PhotoCards = (
    h: Html.H<GalleryMessage>,
    model: GalleryModel,
    deck: PhotoDeck,
    subject: string,
) => {
    const photos = deck.photos;
    const position = positionOf(deck, model.selectedKey);
    const { x, peek, gesture, exit } = traitsOf(model.motion);

    const canSwipe = photos.length > 1;

    // The top card follows the drag and tilts up to 15° at 200px; reduced motion keeps it flat.
    const tilt = model.reducedMotion ? 0 : Math.max(-15, Math.min(15, (x * 15) / 200));
    const topTransform = `translateX(${x}px) rotate(${tilt}deg)`;

    return h.div.class("relative size-full min-h-0 rounded-xl").children(
        ...Array.from({ length: Math.min(2, photos.length) }, (_, offset) => {
            const top = offset === 0;
            const index = (position + (top ? 0 : peek) + photos.length) % photos.length;
            const photo = photos[index];

            if (photo === undefined) return null;

            const swipeable = top && canSwipe;

            const card = h.div
                .key(photo.key)
                .attr("aria-hidden", top ? "false" : "true")
                .class(
                    `absolute inset-0 flex items-center justify-center overflow-hidden rounded-xl bg-muted${swipeable ? " cursor-grab touch-pan-y active:cursor-grabbing" : ""}${!top ? " pointer-events-none" : ""}`,
                )
                .style({
                    zIndex: String(3 - offset),
                    transform: top ? topTransform : "translateX(0px) rotate(0deg)",
                    willChange: swipeable ? "transform" : "auto",
                })
                .attr("data-gallery-top", top ? "" : undefined);

            const content = PhotoContent(
                h,
                model.failedKeys.includes(photo.key),
                photo,
                top ? `${subject} photo ${index + 1} of ${photos.length}` : "",
            );

            return swipeable
                ? card
                      .onMount(
                          TrackSwipe({
                              ready:
                                  !model.shuffling && Option.isNone(gesture) && Option.isNone(exit),
                              pointerId: Option.map(gesture, ({ pointerId }) => pointerId),
                          }),
                      )
                      .children(content)
                : card.children(content);
        }),
    );
};
