import type { Html } from "@effect/ui/html";
import { createCn } from "cn/config";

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

/** A card's root; `className` merges over the card's own spacing and layout classes. */
export const Card = <M>(h: Html.H<M>, className = "") =>
    h.div.attr("data-slot", "card").class(cn(CARD, className));
