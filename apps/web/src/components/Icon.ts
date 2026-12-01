import type { Html } from "@effect/ui/html";
import type { PlusSignIcon } from "@hugeicons-pro/core-solid-rounded";

export type IconGlyph = typeof PlusSignIcon;

const kebabCase = (name: string) => name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);

/**
 * A Hugeicons glyph as an `<svg>` holding its paths, with each path keyed as the glyph keys it.
 * Callers add the `<svg>`'s own attributes.
 */
export const Glyph = <M>(h: Html.H<M>, glyph: IconGlyph) =>
    h.svg.children(
        ...glyph.map(([, attributes]) => {
            const path = h.path.attrs(
                Object.fromEntries(
                    Object.entries(attributes).flatMap(([name, value]) =>
                        name === "key" ? [] : [[kebabCase(name), String(value)]],
                    ),
                ),
            );

            const key = attributes["key"];

            return key === undefined ? path : path.key(String(key));
        }),
    );

/** A decorative glyph, `size` pixels square. */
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
