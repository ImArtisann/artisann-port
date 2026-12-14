import { SiteContent } from "@artisann-port/portfolio-domain/content";
import * as Layer from "effect/Layer";
import { GetSiteContent } from "#queries/GetSiteContent";
import { GetGithub } from "#queries/GetGithub";
import { GetWeather } from "#queries/GetWeather";
import { PublishedContentFeed } from "./content/services/PublishedContentFeed.ts";
import { Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Str from "effect/String";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Activity, activityStream, emptyDesk } from "./presence.ts";
import { CloseUp, Detail } from "./studio/CloseUp.ts";
import { PortfolioApi, InitialContent } from "./studio/content.ts";
import { Petting } from "./studio/Petting.ts";
import { type Fixture, pose, residents, Visit } from "./studio/residents.ts";
import { at, depth, height, labels, surfaces, View, width } from "./studio/scene.ts";
import { sprite } from "./studio/sprites.ts";

const Scene = Html.customElement({
    tag: "studio-scene",
    properties: { inspecting: Schema.Boolean },
});

const fixture = (
    name: Fixture,
    heading: number,
    x: number,
    y: number,
    z: number,
    scale: number,
    order = depth(x, y),
) => ({
    name,
    view:
        name === "Cat-Tree"
            ? undefined
            : name === "Purifier" || name === "Iron"
              ? ("lab" as const)
              : ("desk" as const),
    style: {
        transform: `var(--projection) ${at(x, y, z)} var(--billboard) scale(${scale}) var(--base)`,
        zIndex: order,
    },
    mount: Mount.make(`Studio.${name}`, {}, (node: HTMLCanvasElement) =>
        pose(node, name, heading).pipe(
            Effect.catch((error) => Effect.logError(`Could not load ${name}`, error)),
            Effect.as(Component.noop),
        ),
    ),
});

const fixtures = [
    fixture("Cat-Tree", -45, -53, 427, 0, 1.36),
    fixture("Purifier", 45, -45, 515, 152, 1.1, depth(-43, 573, 1000, -2, -58)),
    fixture("Iron", 45, -42, 637, 152, 0.5, depth(-43, 573, 1000, 1, 64)),
    fixture("Photo", -45, -122, 38, 134, 0.57, depth(-174, 62, 1000, 52, -24)),
    fixture("Teemo", -45, -79, 54, 134, 0.57, depth(-174, 62, 1000, 95, -8)),
    fixture("Skyline", -45, -52, 66, 134, 0.86, depth(-174, 62, 1000, 122, 4)),
    fixture("Keychron-M7-8K", -45, -122, 96, 134, 0.35, depth(-174, 62, 1000, 52, 34)),
];

const empty = fixture("Aeron", 135, -207, 157, 0, 1.2);

const seated = fixture("Jake-working", 135, -206, 137, 0, 1.22);

// The sleeve ends at z=141. Both palms rest just above the key and mouse surfaces.
const hands = [
    fixture("Jake-keys", 151, -232, 116, 127, 1.03, depth(-174, 62, 1000, -58, 54)),
    fixture("Jake-mouse", 171, -143, 120, 127, 1.03, depth(-174, 62, 1000, 31, 58)),
];

const Pov = Html.customElement({ tag: "studio-pov" });

const Destination = Schema.Union([View, Visit]);

const Model = Schema.Struct({
    activity: Activity,
    view: Schema.NullOr(Destination),
    detail: Schema.NullOr(Detail),
});

const Msg = UiSchema.TaggedEnum({
    Presence: { activity: Activity },
    Inspect: { view: Destination },
    Select: { detail: Schema.NullOr(Detail) },
    Back: {},
});

const Cats = Mount.makeStream("Studio.cats", {}, (node: HTMLElement) =>
    Stream.callback<typeof Msg.Type>((queue) =>
        residents(node, (view) => Queue.offerUnsafe(queue, Msg.Inspect({ view }))).pipe(
            Effect.catch((error) => Effect.logError("Could not load cat sprites", error)),
            Effect.forkScoped,
        ),
    ),
);

const presence = Subscription.make(
    "discord",
    activityStream.pipe(
        Stream.changesWith(Schema.toEquivalence(Activity)),
        Stream.map((activity) => Msg.Presence({ activity })),
    ),
);

const views = View.literals;

const panKeys = ["Up", "Left", "Down", "Right"];

function Room(h: Html.H<typeof Msg.Type>, { activity, view }: typeof Model.Type) {
    const cover = activity.now?.artworkUrl;
    const chair = activity.seated ? seated : empty;

    return Scene(h)
        .inspecting(view !== null)
        .children(
            h.div.class("viewport").children(
                h.h1.class("sr-only").children("Hello, my name's Jake. SWE + Automation Architect"),
                h.div
                    .class("world")
                    .style({ width: `${width}px`, height: `${height}px` })
                    .children(
                        h.div.class("room").children(
                            Arr.map(surfaces, ({ style, view, screen, primary }, index) => {
                                const key = `plane-${index}`;

                                if (view === undefined) {
                                    return h.div.key(key).class("plane").style(style);
                                }

                                const action = Msg.Inspect({ view });

                                return primary
                                    ? h.button
                                          .key(key)
                                          .class(
                                              "plane",
                                              "target",
                                              !("backgroundImage" in style) && "wall-art",
                                          )
                                          .style(style)
                                          .attrs({ "aria-label": labels[view], "data-view": view })
                                          .on("click", action)
                                    : h.div
                                          .key(key)
                                          .class("plane", "face")
                                          .style(style)
                                          .attrs({ "aria-hidden": "true", "data-face": view })
                                          .on("click", action)
                                          .children(
                                              screen &&
                                                  cover !== null &&
                                                  cover !== undefined &&
                                                  h.img.key("album").class("album").attrs({
                                                      src: cover,
                                                      alt: "",
                                                      referrerpolicy: "no-referrer",
                                                      draggable: "false",
                                                  }),
                                          );
                            }),
                            Arr.map(fixtures, ({ name, style, mount, view }) => {
                                const canvas = h.canvas
                                    .key(name)
                                    .class("fixture", view !== undefined && "face")
                                    .style(style)
                                    .attrs({ "aria-hidden": "true" })
                                    .onMount(mount());

                                return view === undefined
                                    ? canvas
                                    : canvas
                                          .attr("data-face", view)
                                          .on("click", Msg.Inspect({ view }));
                            }),
                            h.canvas
                                .key(chair.name)
                                .class("chair")
                                .style(chair.style)
                                .attrs(
                                    activity.seated
                                        ? {
                                              role: "img",
                                              "aria-label":
                                                  "Jake working at the keyboard and mouse",
                                          }
                                        : { "aria-hidden": "true" },
                                )
                                .onMount(chair.mount()),
                            activity.seated &&
                                Arr.map(hands, ({ name, style, mount }) =>
                                    h.canvas
                                        .key(name)
                                        .class("working-hand")
                                        .style(style)
                                        .attr("aria-hidden", "true")
                                        .onMount(mount()),
                                ),
                            h.div.key("residents").class("residents").onMount(Cats()),
                        ),
                    ),
            ),
            h.details.class("directory").children(
                h.summary("Explore"),
                h.nav.attrs({ "aria-label": "Studio destinations" }).children(
                    Arr.map(views, (id) =>
                        h.button
                            .key(id)
                            .attr("data-view", id)
                            .on("click", Msg.Inspect({ view: id }))
                            .children(labels[id]),
                    ),
                ),
            ),
            h.div
                .class("pan-controls")
                .attrs({ role: "group", "aria-label": "Pan the room" })
                .children(
                    Arr.map(panKeys, (key) =>
                        h.button
                            .key(key)
                            .attrs({
                                "data-camera": `Arrow${key}`,
                                "aria-label": `Move ${Str.toLowerCase(key)}`,
                            })
                            .children(
                                h.span.style({
                                    backgroundImage: `url(${sprite("Keychron-Q6-Max-top.webp")})`,
                                }),
                            ),
                    ),
                ),
            h.div
                .class("turn-controls")
                .attrs({ role: "group", "aria-label": "Rotate room" })
                .children(
                    h.button
                        .attrs({ "data-camera": "TurnLeft", "aria-keyshortcuts": "ArrowLeft" })
                        .children("Turn left"),
                    h.button
                        .attrs({ "data-camera": "TurnRight", "aria-keyshortcuts": "ArrowRight" })
                        .children("Turn right"),
                ),
            h.div
                .class("zoom-controls")
                .attrs({ role: "group", "aria-label": "Room zoom" })
                .children(
                    h.button.attrs({ "data-camera": "-", "aria-label": "Zoom out" }).children("−"),
                    h.button
                        .attrs({ "data-camera": "Home", "aria-label": "Reset room view" })
                        .children("Reset"),
                    h.button.attrs({ "data-camera": "+", "aria-label": "Zoom in" }).children("+"),
                ),
        );
}

const Props = Schema.Struct({ initialContent: SiteContent });

const studioLive = ({ initialContent }: typeof Props.Type) => {
    const client = PortfolioApi.layer.pipe(
        Layer.provide([PublishedContentFeed.layer, Layer.succeed(InitialContent, initialContent)]),
    );

    return Layer.mergeAll(GetSiteContent.layer, GetGithub.layer, GetWeather.layer).pipe(
        Layer.provideMerge(client),
    );
};

export const Studio = Html.component({ props: Props, name: "Studio", model: Model, message: Msg })
    .make({
        init: () => ({ activity: emptyDesk, view: null, detail: null }),
        subscriptions: ({ model }) => [
            presence,
            model.view !== null &&
                HtmlSubscription.shortcuts([
                    {
                        key: "Escape",
                        whileTyping: true,
                        message: model.detail !== null ? Msg.Select({ detail: null }) : Msg.Back(),
                    },
                ]),
        ],
        update: {
            Presence: ($, { activity }) => $.evolve({ activity }),
            Inspect: ($, { view }) => $.evolve({ view, detail: null }),
            Select: ($, { detail }) =>
                $.evolve({ detail: $.model.detail === detail ? null : detail }),
            Back: ($) => $.evolve({ view: null, detail: null }),
        },
        head: () => [HtmlHead.lang("en")],
        view: (h, model) =>
            h.main.class("studio").children(
                Room(h, model),
                model.view !== null &&
                    Pov(h)
                        .class(
                            Predicate.isString(model.view)
                                ? model.view === "cork"
                                    ? "pinboard"
                                    : model.view
                                : "cats",
                        )
                        .attrs({
                            role: "region",
                            "aria-label": Predicate.isString(model.view)
                                ? labels[model.view]
                                : "Milo and Luna",
                        })
                        .children(
                            h.button.class("back").on("click", Msg.Back()).children("Back"),
                            Predicate.isString(model.view)
                                ? CloseUp(
                                      h,
                                      model.view,
                                      model.activity,
                                      model.detail,
                                      (detail) => Msg.Select({ detail }),
                                      (view) => Msg.Inspect({ view }),
                                  )
                                : Petting(h, model.view),
                        ),
            ),
    })
    .pipe(Component.provide(studioLive));
