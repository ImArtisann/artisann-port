import type { Photo, PhotoTag } from "@artisann-port/presence/photos";
import { Html } from "@effect/ui/html";
import {
    HtmlLocator,
    HtmlPlay,
    TestAnimationFrames,
    TestMediaQueries,
} from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Array as Arr, Effect, Layer, Option, Schema, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";

import {
    Gallery,
    GalleryMessage,
    TrackSwipe,
    TrackVisibility,
} from "../src/gallery/components/Gallery.ts";
import { ApiError, PortfolioHttp } from "../src/lib/api-client.ts";
import { extra, life } from "./gallery-photos.ts";

type Response = readonly Photo[] | "fail";

/** A `PortfolioHttp` whose photo reads answer from a script and are counted per tag. */
const makeHttp = (responses: Record<PhotoTag, Response[]>) => {
    const calls: PhotoTag[] = [];

    const layer = Layer.succeed(
        PortfolioHttp,
        PortfolioHttp.of({
            content: Effect.die("content is not read by the gallery"),
            github: Effect.die("github is not read by the gallery"),
            weather: Effect.die("weather is not read by the gallery"),
            submitNote: () => Effect.die("notes are not sent by the gallery"),
            photos: (tag) =>
                Effect.suspend(() => {
                    calls.push(tag);
                    const script = responses[tag];
                    const response = script.length > 1 ? script.shift() : script[0];

                    return response === undefined || response === "fail"
                        ? Effect.fail(
                              new ApiError({
                                  operation: "photos",
                                  cause: "the scripted photo read failed",
                              }),
                          )
                        : Effect.succeed(response);
                }),
        }),
    );

    /** Answers every later read of `tag` with `response`. */
    const respond = (tag: PhotoTag, response: Response) => {
        responses[tag] = [response];
    };

    return { calls, layer, respond };
};

const play = <A, E>(
    effect: Effect.Effect<
        A,
        E,
        | PortfolioHttp
        | TestHost.TestHost
        | TestMediaQueries.TestMediaQueries
        | TestAnimationFrames.TestAnimationFrames
        | Scope.Scope
    >,
    http: Layer.Layer<PortfolioHttp>,
) =>
    Effect.runPromise(
        effect.pipe(
            Effect.scoped,
            Effect.provide(
                Layer.mergeAll(http, TestMediaQueries.layer, TestAnimationFrames.layer).pipe(
                    Layer.provideMerge(
                        TestHost.layer().pipe(Layer.provideMerge(TestClock.layer())),
                    ),
                ),
            ),
        ),
    );

const lifeGroup = (placement: "life-desktop" | "life-mobile") =>
    Locator.attr("id", `portfolio-gallery-${placement}`);

const topImage = (position: number, count = 3) =>
    Locator.attr("alt", `Life photo ${position} of ${count}`);

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const settleFrames = Effect.gen(function* () {
    yield* Effect.forEach(
        Arr.makeBy(120, () => 16),
        (ms) => TestAnimationFrames.fire(ms),
        {
            discard: true,
        },
    );
    yield* TestHost.settle;
});

/** Both life placements, as the portfolio shell lays them out. */
const LifeGalleries = Html.component({
    name: "LifeGalleries",
    model: Schema.Struct({}),
    message: Schema.Never,
}).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) =>
        h.div(
            Gallery(h, { key: "life-desktop", props: { placement: "life-desktop" } }),
            Gallery(h, { key: "life-mobile", props: { placement: "life-mobile" } }),
        ),
});

describe("Gallery", () => {
    it("shares one fetch between both life placements and refreshes it every 60 seconds", async () => {
        const http = makeHttp({ life: [life, [...life, extra]], cats: [[]] });
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(LifeGalleries, {});
                expect(http.calls).toEqual(["life"]);
                // Each placement still shuffles its own deck from the shared result.
                const timeline = TestHost.formatTimeline(p.root.log());

                yield* Effect.forEach(
                    ["life-desktop", "life-mobile"] as const,
                    (placement) =>
                        Effect.gen(function* () {
                            expect(timeline).toContain(
                                `/LifeGalleries/Gallery[${placement}] Update ShuffledPhotos`,
                            );
                            yield* p
                                .expect(Locator.inside(lifeGroup(placement), topImage(1)))
                                .toExist();
                        }),
                    { discard: true },
                );

                yield* TestClock.adjust("59 seconds");
                yield* TestHost.settle;
                expect(http.calls).toEqual(["life"]);
                yield* TestClock.adjust("1 second");
                yield* TestHost.settle;
                expect(http.calls).toEqual(["life", "life"]);

                yield* Effect.forEach(
                    ["life-desktop", "life-mobile"] as const,
                    (placement) =>
                        p.expect(Locator.inside(lifeGroup(placement), topImage(1, 4))).toExist(),
                    { discard: true },
                );
            }),
            http.layer,
        );
    });

    it("shows the unavailable state when a fetch fails, and keeps shown photos on a failed refresh", async () => {
        const failing = makeHttp({ life: ["fail"], cats: ["fail"] });
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(Gallery, { placement: "cats" });
                yield* p
                    .expect(Locator.attr("data-slot", "empty"))
                    .toHaveAttribute("role", "status");
                yield* p.expect(Locator.text("Cat photos are temporarily unavailable.")).toExist();
            }),
            failing.layer,
        );
        const flaky = makeHttp({ life: [life, "fail"], cats: [[]] });
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(Gallery, { placement: "life-mobile" });
                yield* p.expect(topImage(1)).toExist();
                yield* TestClock.adjust("60 seconds");
                yield* TestHost.settle;
                yield* p.expect(topImage(1)).toExist();
                yield* p
                    .expect(HtmlLocator.role("status"))
                    .toHaveText("Life photo 1 of 3. Photo updates are temporarily unavailable.");
            }),
            flaky.layer,
        );
    });

    it("moves with the arrow keys and leaves other keys alone", async () => {
        const http = makeHttp({ life: [life], cats: [[]] });
        await play(
            Effect.gen(function* () {
                yield* TestMediaQueries.set(REDUCED_MOTION, true);
                const p = yield* HtmlPlay.make(Gallery, { placement: "life-desktop" });
                const group = lifeGroup("life-desktop");
                yield* p.keydown(group, "ArrowRight");
                yield* p.expect(topImage(2)).toExist();
                yield* p.keydown(group, "ArrowLeft");
                yield* p.keydown(group, "ArrowLeft");
                yield* p.expect(topImage(3)).toExist();
                yield* p.keydown(group, "Enter");
                yield* p.expectIgnored();
                yield* p.expect(topImage(3)).toExist();
            }),
            http.layer,
        );
    });

    it("commits a swipe past 80px or 400px/s and snaps a shorter, slower one back", async () => {
        const http = makeHttp({ life: [life], cats: [[]] });
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(Gallery, { placement: "life-desktop" });
                const top = Locator.attr("data-gallery-top");

                const swipe = (
                    moves: ReadonlyArray<readonly [x: number, at: number]>,
                    end: number,
                ) =>
                    Effect.gen(function* () {
                        yield* p.mounted(
                            top,
                            TrackSwipe,
                            GalleryMessage.StartedPointer({ pointerId: 1, x: 200, y: 100, at: 0 }),
                        );

                        yield* Effect.forEach(
                            moves,
                            ([x, at]) =>
                                p.mounted(
                                    top,
                                    TrackSwipe,
                                    GalleryMessage.MovedPointer({ pointerId: 1, x, y: 102, at }),
                                ),
                            { discard: true },
                        );
                        const [x] = moves.at(-1) ?? [200];
                        yield* p.mounted(
                            top,
                            TrackSwipe,
                            GalleryMessage.ReleasedPointer({ pointerId: 1, x, at: end }),
                        );
                    });

                // 40px over 400ms: under both thresholds, so the card follows and snaps back.
                yield* p.mounted(
                    top,
                    TrackSwipe,
                    GalleryMessage.StartedPointer({ pointerId: 1, x: 200, y: 100, at: 0 }),
                );
                yield* p.mounted(
                    top,
                    TrackSwipe,
                    GalleryMessage.MovedPointer({ pointerId: 1, x: 240, y: 102, at: 200 }),
                );
                yield* p.expect(top).toHaveStyle({ transform: "translateX(28px) rotate(2.1deg)" });
                yield* p.mounted(
                    top,
                    TrackSwipe,
                    GalleryMessage.ReleasedPointer({ pointerId: 1, x: 240, at: 400 }),
                );
                yield* settleFrames;
                yield* p.expect(topImage(1)).toExist();
                yield* p.expect(top).toHaveStyle({ transform: "translateX(0px) rotate(0deg)" });

                // 90px to the left commits toward the next photo.
                yield* swipe([[110, 300]], 600);
                yield* settleFrames;
                yield* p.expect(topImage(2)).toExist();

                // 30px in 16ms is a flick to the right, back to the previous photo.
                yield* swipe([[230, 16]], 20);
                yield* settleFrames;
                yield* p.expect(topImage(1)).toExist();

                // A mostly vertical drag gives the page back to scrolling.
                yield* p.mounted(
                    top,
                    TrackSwipe,
                    GalleryMessage.StartedPointer({ pointerId: 2, x: 200, y: 100, at: 0 }),
                );
                yield* p.mounted(
                    top,
                    TrackSwipe,
                    GalleryMessage.MovedPointer({ pointerId: 2, x: 202, y: 140, at: 16 }),
                );
                yield* p.expectMount(TrackSwipe({ ready: true, pointerId: Option.none() }));
                yield* p.mounted(
                    top,
                    TrackSwipe,
                    GalleryMessage.ReleasedPointer({ pointerId: 2, x: 20, at: 32 }),
                );
                yield* settleFrames;
                yield* p.expect(topImage(1)).toExist();
            }),
            http.layer,
        );
    });

    it("advances on its own only while visible, unhovered, unfocused and in a shown document", async () => {
        const http = makeHttp({ life: [life], cats: [[]] });
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(Gallery, { placement: "life-desktop" });
                const group = lifeGroup("life-desktop");

                const wait = Effect.gen(function* () {
                    yield* TestClock.adjust("2500 millis");
                    yield* TestHost.settle;
                    yield* settleFrames;
                });

                const pointer = {
                    button: 0,
                    x: 0,
                    y: 0,
                    shift: false,
                    ctrl: false,
                    alt: false,
                    meta: false,
                    pointerId: 1,
                    pointerType: "mouse",
                };

                yield* wait;
                yield* p.expect(topImage(1)).toExist();
                yield* p.mounted(group, TrackVisibility, true);
                yield* wait;
                yield* p.expect(topImage(2)).toExist();

                yield* p.fire(group, "pointerenter", pointer);
                yield* wait;
                yield* p.expect(topImage(2)).toExist();
                yield* p.fire(group, "pointerleave", pointer);
                yield* wait;
                yield* p.expect(topImage(3)).toExist();

                yield* p.focus(group);
                yield* wait;
                yield* p.expect(topImage(3)).toExist();
                yield* p.blur(group);
                yield* wait;
                yield* p.expect(topImage(1)).toExist();

                yield* TestHost.setVisible(false);
                yield* TestHost.settle;
                yield* wait;
                yield* p.expect(topImage(1)).toExist();
                yield* TestHost.setVisible(true);
                yield* TestHost.settle;
                yield* wait;
                yield* p.expect(topImage(2)).toExist();

                yield* p.mounted(group, TrackVisibility, false);
                yield* wait;
                yield* p.expect(topImage(2)).toExist();
            }),
            http.layer,
        );
    });

    it("replaces an image that fails to load with its placeholder", async () => {
        const http = makeHttp({ life: [life], cats: [[]] });
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(Gallery, { placement: "life-mobile" });
                yield* p.fire(topImage(1), "error", {});
                yield* p.expect(topImage(1)).toBeAbsent();
                yield* p.expect(Locator.text("Photo unavailable")).toExist();
                yield* p.expect(HtmlLocator.role("status")).toHaveText("Life photo 1 of 3.");
            }),
            http.layer,
        );
    });

    it("keeps the visitor's order and selection across refreshes", async () => {
        const http = makeHttp({ life: [life], cats: [[]] });
        await play(
            Effect.gen(function* () {
                yield* TestMediaQueries.set(REDUCED_MOTION, true);
                const p = yield* HtmlPlay.make(Gallery, { placement: "life-desktop" });
                const group = lifeGroup("life-desktop");

                const shown = () =>
                    Locator.get(p.root.container, Locator.inside(group, Locator.attr("alt", /\S/)))
                        .attrs?.["src"];

                const expectShown = (photo: Photo, position: number, count: number) =>
                    Effect.gen(function* () {
                        yield* p.expect(topImage(position, count)).toExist();
                        expect(shown()).toBe(photo.url);
                    });

                // Learn the shuffled order by stepping once around the deck.
                const shownPhoto = () =>
                    Option.getOrThrow(Arr.findFirst(life, ({ url }) => url === shown()));

                const first = shownPhoto();
                yield* p.keydown(group, "ArrowRight");
                const second = shownPhoto();
                yield* p.keydown(group, "ArrowRight");
                const third = shownPhoto();
                yield* p.keydown(group, "ArrowRight");
                yield* expectShown(first, 1, 3);
                yield* p.keydown(group, "ArrowRight");
                yield* expectShown(second, 2, 3);

                // A reordered response with a new photo: the deck keeps its order and
                // selection, and the new photo goes last.
                http.respond("life", [third, second, extra, first]);
                yield* TestClock.adjust("60 seconds");
                yield* TestHost.settle;
                yield* expectShown(second, 2, 4);

                yield* Effect.forEach(
                    [
                        [third, 3],
                        [extra, 4],
                        [first, 1],
                        [second, 2],
                    ] as const,
                    ([photo, position]) =>
                        Effect.gen(function* () {
                            yield* p.keydown(group, "ArrowRight");
                            yield* expectShown(photo, position, 4);
                        }),
                    { discard: true },
                );

                // The shown photo was deleted: its first surviving successor takes its place.
                http.respond("life", [extra, first, third]);
                yield* TestClock.adjust("60 seconds");
                yield* TestHost.settle;
                yield* expectShown(third, 2, 3);
            }),
            http.layer,
        );
    });

    it("waits a full period after a visitor's advance before advancing on its own", async () => {
        const http = makeHttp({ life: [life], cats: [[]] });
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(Gallery, { placement: "life-desktop" });
                const group = lifeGroup("life-desktop");

                const elapse = (millis: number) =>
                    Effect.gen(function* () {
                        yield* TestClock.adjust(millis);
                        yield* TestHost.settle;
                        yield* settleFrames;
                    });

                yield* p.mounted(group, TrackVisibility, true);
                yield* elapse(1_500);
                yield* p.expect(topImage(1)).toExist();
                yield* p.keydown(group, "ArrowRight");
                yield* settleFrames;
                yield* p.expect(topImage(2)).toExist();
                // The original deadline passes 1s later, and nothing moves.
                yield* elapse(1_000);
                yield* elapse(1_499);
                yield* p.expect(topImage(2)).toExist();
                // 2.5s after the visitor's advance, rotation resumes.
                yield* elapse(1);
                yield* p.expect(topImage(3)).toExist();
            }),
            http.layer,
        );
    });
});
