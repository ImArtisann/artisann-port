import type { Html } from "@effect/ui/html";
import type { PlusSignIcon } from "@hugeicons-pro/core-solid-rounded";

export type IconGlyph = typeof PlusSignIcon;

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
                        name === "key"
                            ? []
                            : [
                                  [
                                      name.replace(
                                          /[A-Z]/gu,
                                          (letter) => `-${letter.toLowerCase()}`,
                                      ),
                                      String(value),
                                  ],
                              ],
                    ),
                ),
            );
            const key = attributes["key"];
            return key === undefined ? path : path.key(String(key));
        }),
    );
