import { DEFAULT_ASSETS_HOST } from "@artisann-port/assets/config";
import type { AssetPath } from "@artisann-port/assets/manifest";
import {
    assetBreakpoints,
    assetDimensions,
    assetHost,
    assetSrc,
    assetUrl,
} from "@artisann-port/assets/urls";
import type { Html } from "@effect/ui/html";
import { createCn } from "cn/config";
import { Glyph, type IconGlyph } from "./icon.ts";

const cn = createCn({
    extend: {
        classGroups: {
            "font-size": [
                {
                    text: [
                        "aside",
                        "caption",
                        "image-caption",
                        "label",
                        "heading",
                        "subheading",
                        "wordmark",
                        "title",
                        "project",
                        "display",
                    ],
                },
            ],
        },
    },
});

const CARD =
    "group/card flex min-w-0 flex-col gap-(--card-spacing) rounded-xl py-(--card-spacing) text-sm [--card-spacing:--spacing(6)] bg-card text-card-foreground inset-ring inset-ring-border";
export const CARD_CONTENT = "px-(--card-spacing)";
export const CARD_HEADER =
    "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-xl px-(--card-spacing)";
export const ICON_BUTTON =
    "group/button inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[transform,translate,opacity,color,background-color,border-color,box-shadow] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 hover:bg-muted hover:text-foreground dark:hover:bg-muted/50 lg:size-9";

export const Icon = <M>(h: Html.H<M>, glyph: IconGlyph, size = 18, className = "") =>
    Glyph(h, glyph)
        .attrs({
            xmlns: "http://www.w3.org/2000/svg",
            viewBox: "0 0 24 24",
            width: String(size),
            height: String(size),
            fill: "none",
            "aria-hidden": "true",
        })
        .class("shrink-0", className);

/** A card's root; `className` merges over the card's own spacing and layout classes. */
export const Card = <M>(h: Html.H<M>, className = "") =>
    h.div.attr("data-slot", "card").class(cn(CARD, className));

export const AssetImage = <M>(
    h: Html.H<M>,
    asset: AssetPath,
    alt: string,
    width: number,
    className: string,
    eager = false,
) => {
    const dimensions = assetDimensions(asset);
    const host = assetHost(import.meta.env.PUBLIC_ASSETS_HOST ?? "") || DEFAULT_ASSETS_HOST;
    const transform = import.meta.env.PUBLIC_ASSETS_TRANSFORM === "true";
    const transformed = (size: number) =>
        `https://${host}/cdn-cgi/image/width=${size},format=auto,fit=scale-down,metadata=none,quality=82${assetSrc(asset)}`;
    return h.img.attrs({
        src: transform ? transformed(width) : assetUrl(asset, `https://${host}`),
        alt,
        width: String(width),
        height: String(Math.round((width * dimensions.height) / dimensions.width)),
        loading: eager ? "eager" : "lazy",
        decoding: "async",
        class: className,
        srcset: transform
            ? assetBreakpoints(asset)
                  .map((size) => `${transformed(size)} ${size}w`)
                  .join(", ")
            : undefined,
        sizes: transform ? `${width}px` : undefined,
    });
};
