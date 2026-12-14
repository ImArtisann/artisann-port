import { Html } from "effect/ui/html";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { PhotoTag } from "@artisann-port/presence/photos";
import { Activity } from "../presence.ts";
import { Cork } from "./Cork.ts";
import { PhotoFrame } from "./PhotoFrame.ts";
import { labels, type View } from "./scene.ts";
import { sprite } from "./sprites.ts";
import { Zen } from "./Zen.ts";
import "./close-up.css";

const MusicScreen = Html.customElement({ tag: "studio-music", properties: { activity: Activity } });

const devices = ["MINI-1", "MINI-2", "HP-1", "HP-2", "HP-3", "HP-4"] as const;

const Item = Schema.Literals(["Bailey", "Bench", ...devices]);

export const Detail = Schema.Union([Item, Schema.Int, PhotoTag]);

const albums = [
    ["GO:OD AM", "Mac Miller"],
    ["Under Pressure", "Logic"],
    ["Circles", "Mac Miller"],
    ["Make Believe", "Weezer"],
    ["Swimming", "Mac Miller"],
    ["Goblin", "Tyler, the Creator"],
    ["AM", "Arctic Monkeys"],
    ["2014 Forest Hills Drive", "J. Cole"],
    ["808s & Heartbreak", "Kanye West"],
    ["Watching Movies with the Sound Off", "Mac Miller"],
    ["Gorillaz", "Gorillaz"],
    ["Doris", "Earl Sweatshirt"],
    ["The Water[s]", "Mick Jenkins"],
    ["Because the Internet", "Childish Gambino"],
    ["DAMN.", "Kendrick Lamar"],
] as const;

const deskItems = [
    ["e7-top", "tabletop", "FlexiSpot E7", "Standing desk with a walnut top."],
    [
        "HUANUO-Arm-front",
        "arm arm-left",
        "HUANUO monitor arm",
        "Holds the MSI MAG 401QR ultrawide.",
    ],
    [
        "HUANUO-Arm-front",
        "arm arm-right",
        "HUANUO monitor arm",
        "Holds the Acer KG251Q beside my main display.",
    ],
    [
        "YU2-Left-front",
        "speaker left-speaker",
        "Kanto YU2",
        "Left channel of my powered desktop speakers.",
    ],
    [
        "YU2-Right-front",
        "speaker right-speaker",
        "Kanto YU2",
        "Right channel of my desktop speakers.",
    ],
    ["MacBook-Closed-top", "macbook", "MacBook Pro", "M4, in Space Black."],
    [
        "HP-Thunderbolt-120W-G4-front",
        "dock",
        "HP Thunderbolt Dock 120W G4",
        "Power and desktop connections over one Thunderbolt cable.",
    ],
    ["Mat-top", "mouse-pad", "Desk mat", "A single surface for my keyboard, wrist rest and mouse."],
    [
        "Keychron-Q6-Max-top",
        "keyboard",
        "Keychron Q6 Max",
        "Matt3o MT3 /dev/tty keycaps with Gateron Oil King v2 switches.",
    ],
    [
        "Walnut-Wrist-Rest-top",
        "wrist-rest",
        "Walnut wrist rest",
        "A full-width rest for the Q6 Max.",
    ],
    [
        "Keychron-M7-8K-top",
        "mouse",
        "Keychron M7 8K",
        "Wireless mouse with an 8,000 Hz polling rate.",
    ],
    ["Photo-front", "photo", "Framed photo", "A little keepsake beside my keyboard."],
    ["Teemo-front", "figurine", "Teemo", "The Swift Scout from League of Legends."],
    [
        "Skyline-front",
        "skyline",
        "LEGO Nissan Skyline GT-R (R34)",
        "The silver and blue Skyline from 2 Fast 2 Furious.",
    ],
] as const;

interface DeskActions<M> {
    inspect: (view: View) => M;
    select: (id: Selection) => M;
}

type Selection = Schema.Schema.Type<Schema.NullOr<typeof Detail>>;

const items = {
    Bailey: [
        "In memory of bailey",
        "The goodest of them all 2013-2021",
        "Bailey’s portrait",
        "Portrait",
    ],
    Bench: [
        "My gym PRs",
        "Bench press: 315 lb, Squat: 485 lb, Deadlift: 525 lb",
        "Barbell bench",
        "PRs",
    ],
    "MINI-1": ["Mac Mini", "Mac Mini - 1"],
    "MINI-2": ["Mac Mini", "Mac Mini - 2"],
    "HP-1": ["HP-1", "HP EliteDesk 800 G5"],
    "HP-2": ["HP-2", "HP EliteDesk 800 G9"],
    "HP-3": ["HP-3", "HP EliteDesk 800 G9"],
    "HP-4": ["HP-4", "HP EliteDesk 800 G9"],
} as const;

const domains =
    "Domains: editor.so, fym.me, jtw.lol, kyros.gg, leftover.app, purio.me, rate.cat, twisted.to, workflo.so";

function Art<M>(h: Html.H<M>, file: string, name: string, alt = "") {
    return h.img.class(name).attrs({ src: sprite(`${file}.webp`), alt, draggable: "false" });
}

function Vinyl<M>(h: Html.H<M>, select?: (id: Selection) => M) {
    const sheet = `url(${sprite("Vinyl-sheet.webp")})`;

    return h.div
        .class("records")
        .attrs({
            role: select !== undefined ? "group" : "img",
            "aria-label": "Fifteen framed album covers from Jake’s vinyl collection",
        })
        .children(
            Arr.map(albums, ([title, artist], i) => {
                const sleeve = h.div.key(String(i)).style({
                    backgroundImage: sheet,
                    backgroundPosition: `${(i % 5) * 25}% ${Math.floor(i / 5) * 50}%`,
                });

                if (select === undefined) {
                    return sleeve;
                }

                const action = select(i);

                return sleeve
                    .attrs({ role: "button", tabindex: "0", "aria-label": `${title} · ${artist}` })
                    .on("click", action)
                    .on("keydown", ({ key }) =>
                        key === "Enter" || key === " " ? action : undefined,
                    );
            }),
        );
}

function Displays<M>(h: Html.H<M>, view: View, activity: Activity, inspect?: (view: View) => M) {
    const monitor = (name: string, destination: View) => {
        const display = h.div.class("monitor", name);

        if (inspect === undefined) {
            return display;
        }

        const model = name === "msi" ? "MSI MAG 401QR" : "Acer KG251Q";
        const action = inspect(destination);

        return display
            .attrs({
                role: "link",
                tabindex: "0",
                "aria-label": `${labels[destination]} · ${model}`,
            })
            .on("click", action)
            .on("keydown", ({ key }) => (key === "Enter" ? action : undefined));
    };

    return [
        monitor("msi", "portfolio").children(
            Art(h, "MSI-MAG401QR-front", "bezel"),
            h.div
                .class("glass")
                .children(
                    view === "portfolio"
                        ? Zen(h, { key: "zen" })
                        : Art(h, "Zen-github", "screen-print"),
                ),
        ),
        monitor("acer", "music").children(
            Art(h, "Acer-KG251Q-front", "bezel"),
            h.div.class("glass").children(
                view === "music"
                    ? MusicScreen(h).activity(activity)
                    : [
                          Art(h, "Studio-Music", "screen-print"),
                          activity.now?.artworkUrl &&
                              h.img.class("desk-cover").attrs({
                                  src: activity.now.artworkUrl,
                                  alt: "",
                                  referrerpolicy: "no-referrer",
                              }),
                      ],
            ),
        ),
    ];
}

function Workstation<M>(h: Html.H<M>, view: View, activity: Activity, actions?: DeskActions<M>) {
    return h.div.class("workstation").children(
        Vinyl(h),
        Displays(h, view, activity, actions?.inspect),
        Art(h, "e7-front", "legs"),
        Arr.map(deskItems, ([file, name, label], index) => {
            const image = Art(h, file, name, label).key(name);

            if (actions === undefined) {
                return image;
            }

            const action = actions.select(index);

            return image
                .attrs({ role: "button", tabindex: "0" })
                .on("click", action)
                .on("keydown", ({ key }) => (key === "Enter" || key === " " ? action : undefined));
        }),
    );
}

function Caption<M>(h: Html.H<M>, title: string, description: string) {
    return h.div
        .class("caption")
        .style({ borderImageSource: `url(${sprite("Note-caption.webp")})` })
        .children(h.h2(title), h.p(description));
}

function Equipment<M>(h: Html.H<M>) {
    return [
        Art(h, "Bench-top", "bench-top"),
        Art(h, "Purifier-front", "purifier"),
        Art(h, "Mat-top", "mat"),
        Art(h, "Iron-front", "iron"),
    ];
}

function Inspectable<M>(
    h: Html.H<M>,
    id: typeof Item.Type,
    active: Selection,
    select: (id: Selection) => M,
) {
    const [title, description, label = id, template = "Description"] = items[id];

    return h.div
        .key(id)
        .class("inspectable")
        .attr("data-item", id)
        .children(
            h.button
                .class("inspect-item")
                .attrs({ "aria-label": label, "aria-expanded": `${active === id}` })
                .on("click", select(id)),
            active === id &&
                h.div
                    .class("bubble")
                    .attr("role", "status")
                    .children(
                        Art(h, `Note-${template}`, "note-frame"),
                        id === "Bench"
                            ? h.span.class("sr-only").children(`${title}. ${description}`)
                            : [
                                  h.h2(title),
                                  h.p(description),
                                  id === "Bailey" &&
                                      h.span.class("memorial-trim").style({
                                          backgroundImage: `url(${sprite("Note-Portrait.webp")})`,
                                      }),
                              ],
                        h.button
                            .class("dismiss")
                            .attr("aria-label", "Close note")
                            .on("click", select(null)),
                    ),
        );
}

/** @internal Studio view bound to the app's experimental HTML host. */
export function CloseUp<M>(
    h: Html.H<M>,
    view: View,
    activity: Activity,
    detail: Selection,
    select: (id: Selection) => M,
    inspect: (view: View) => M,
) {
    const floor = h.div
        .class("floor")
        .style({ backgroundImage: `url(${sprite("Studio-wall-vinyl.webp")})` });

    const zoom = Predicate.isNumber(detail) ? detail : undefined;
    const art = zoom === undefined ? undefined : deskItems[zoom];
    const record = zoom === undefined ? undefined : albums[zoom];

    const enlarge = (label: string) => {
        const dismiss = select(null);

        return h.dialog
            .class("enlarged")
            .modal(true)
            .attr("aria-label", label)
            .on("click", dismiss)
            .on("cancel", dismiss)
            .on("keydown", ({ key }) => (key === "Enter" || key === " " ? dismiss : undefined));
    };

    switch (view) {
        case "portfolio":
        case "music":
            return Workstation(h, view, activity);
        case "desk":
            return [
                h.div
                    .class("desk-scroll")
                    .attrs({ tabindex: "0", "aria-label": "Walnut desk and collectibles" })
                    .children(Workstation(h, view, activity, { inspect, select })),
                art &&
                    enlarge(art[2]).children(
                        Art(h, art[0], "souvenir"),
                        Caption(h, art[2], art[3]),
                    ),
            ];
        case "vinyl":
            return [
                Vinyl(h, select),
                h.div.class("below-records").children(Displays(h, view, activity)),
                record &&
                    zoom !== undefined &&
                    enlarge(`${record[0]} · ${record[1]}`).children(
                        h.div.class("sleeve").style({
                            backgroundImage: `url(${sprite("Vinyl-sheet.webp")})`,
                            backgroundPosition: `${(zoom % 5) * 25}% ${Math.floor(zoom / 5) * 50}%`,
                        }),
                        Caption(h, record[0], record[1]),
                    ),
            ];
        case "cork":
            return [
                Art(h, "Studio-door-7", "workshop-door"),
                h.div.class("beside-board").children(Displays(h, view, activity)),
                h.div.class("cork-frame").children(Cork(h, { key: "cork" })),
            ];
        case "domains":
            return [
                Art(h, "Whiteboard", "whiteboard", domains),
                h.div.class("below-board").children(Equipment(h)),
            ];
        case "shelf":
            return [
                floor,
                Art(h, "Studio-door-6", "studio-door"),
                Workstation(h, view, activity),
                Art(h, "Jake-neon", "neon", "Hello, my name's Jake. SWE + Automation Architect"),
                h.div.class("shelves").children(
                    Art(
                        h,
                        "Shelf-Loaded",
                        "cabinet",
                        "Bookshelf with Bailey’s portrait, collectibles and miniature gym bench",
                    ),
                    Arr.map(PhotoTag.literals, (tag) =>
                        PhotoFrame(h, tag, {
                            active: detail === tag,
                            open: select(tag),
                            dismiss: select(null),
                        }),
                    ),
                    Inspectable(h, "Bailey", detail, select),
                    Inspectable(h, "Bench", detail, select),
                ),
            ];
        case "lab":
            return [
                floor,
                Art(h, "Cat-Tree-front", "tree-side"),
                h.div.class("workbench").children(
                    Art(h, "Bench-front", "bench"),
                    Equipment(h),
                    h.div.class("rack").children(
                        Art(h, "Lab-full-detail", "servers", "Home lab rack"),
                        Arr.map(devices, (id) => Inspectable(h, id, detail, select)),
                    ),
                ),
            ];
    }
}
