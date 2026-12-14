import { Html } from "effect/ui/html";
import * as Str from "effect/String";
import type { Visit } from "./residents.ts";
import { sprite } from "./sprites.ts";
import "./petting.css";

// The two shared poses each have a second row for Luna. The artwork is
// centred in 96px cells; keep hit areas tight to the original silhouettes.
const poses = {
    "Milo-sit": [0, 50, 77],
    "Milo-walk": [1, 35, 65],
    "Milo-sleep": [2, 56, 34],
    "Luna-sit": [3, 48, 75],
    "Luna-walk": [4, 41, 61],
    "Luna-sleep": [5, 58, 32],
    "Luna-belly": [6, 48, 89],
    "Milo-Luna-cuddle": [7, 80, 62],
    "Milo-Luna-nap": [9, 80, 39],
} as const satisfies Record<Visit["pose"], readonly [number, number, number]>;

const Portrait = Html.customElement({ tag: "pet-portrait" });

/** @internal Studio view bound to the app's experimental HTML host. */
export function Petting<M>(h: Html.H<M>, { pose, perched }: Visit) {
    const [row, width, height] = poses[pose];
    const pair = Str.startsWith(pose, "Milo-Luna");
    const sleeping = Str.endsWith(pose, "sleep") || Str.endsWith(pose, "nap");
    const name = pair ? "Milo and Luna" : Str.startsWith(pose, "Milo") ? "Milo" : "Luna";

    const portrait = Portrait(h)
        .class("pet")
        .attrs({
            role: "button",
            tabindex: "0",
            "aria-label": `Pet ${name}`,
            "data-pose": pose,
            "aria-keyshortcuts": pair ? "ArrowLeft ArrowRight Enter Space" : "Enter Space",
        })
        .style({
            width: `${width}em`,
            height: `${height}em`,
            "--row": String(row),
            "--hand": `url(${sprite("Petting-hand.webp")})`,
        });

    return h.div.class("cat-view", perched && "perched").children(
        h.div.class("pet-floor").style({
            backgroundImage: `url(${sprite(perched ? "Cat-Tree-top.webp" : "Studio-wall-vinyl.webp")})`,
        }),
        !perched && h.img.class("desk-foot").attrs({ src: sprite("e7-front.webp"), alt: "" }),
        !perched &&
            h.img
                .class("chair-foot")
                .attrs({ src: sprite("Herman-Miller-Aeron-right.webp"), alt: "" }),
        (pair ? portrait.attr("data-pair", "") : portrait)
            .attrs(sleeping ? { "data-sleeping": "" } : {})
            .children(
                h.span
                    .class("fur")
                    .style({ backgroundImage: `url(${sprite("Petting-cats.webp")})` }),
                h.span.class("stroke"),
                h.span.class("purr"),
            ),
    );
}
