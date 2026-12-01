import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import {
    AppNoDeps,
    ExitCard,
    HeartPhoto,
    LoadPage,
    PostComment,
    ReadHeart,
    RestoreScroll,
} from "../src/App.ts";
import { AppMessage, type AppProps, type Page } from "../src/app-state.ts";
import { PhotoCountsFeed } from "../src/photo-counts.ts";
import { CatsRoute } from "../src/routes.ts";
import { ScrollMemory } from "../src/scroll.ts";
import { comment, homeProps, photoA, photoB, photoProps, topPage } from "./app-fixtures.ts";

const pages = {
    Home: homeProps().initialPage,
    Top: topPage([photoB, photoA]),
    Photo: photoProps().initialPage,
    NotFound: { ...topPage([]), kind: "NotFound", path: "/nope", entries: [] },
} satisfies Record<CatsRoute["_tag"], Page>;

/** The app over fakes: an API that refuses hearts, instant card exits, and fixed live counts. */
const testApp = (watched: Array<string>, counts: Readonly<Record<string, number>>) =>
    AppNoDeps.pipe(
        Component.provide(
            Layer.mergeAll(
                LoadPage.toLayer(({ route, generation }) =>
                    Effect.succeed(
                        AppMessage.CompletedLoadPage({ generation, page: pages[route._tag] }),
                    ),
                ),
                HeartPhoto.toLayer(({ key }) =>
                    Effect.succeed(
                        AppMessage.FailedHeartPhoto({
                            key,
                            message: "Slow down, tiger.",
                            uncertain: false,
                        }),
                    ),
                ),
                ReadHeart.toLayer(() => Effect.die("ReadHeart is not part of these plays")),
                PostComment.toLayer(() => Effect.die("PostComment is not part of these plays")),
                ExitCard.toLayer((swipe) => Effect.succeed(AppMessage.CompletedExitCard(swipe))),
                RestoreScroll.toLayer(() => Effect.void),
                Layer.succeed(ScrollMemory, { track: Stream.never, restore: () => Effect.void }),
                Layer.succeed(PhotoCountsFeed, {
                    watch: (key) => {
                        watched.push(key);
                        const likes = counts[key];
                        return likes === undefined ? Stream.empty : Stream.make(likes);
                    },
                }),
            ),
        ),
    );

const play = <A, E>(
    url: string,
    body: Effect.Effect<A, E, TestHost.TestHost | Router.Router | Scope.Scope>,
) =>
    Effect.runPromise(
        body.pipe(
            Effect.scoped,
            Effect.provide(
                Router.memory({ routes: CatsRoute, url }).pipe(
                    Layer.provideMerge(
                        TestHost.layer().pipe(Layer.provideMerge(TestClock.layer())),
                    ),
                ),
            ),
        ),
    );

const mount = (
    props: AppProps,
    watched: Array<string>,
    counts: Readonly<Record<string, number>> = {},
) => HtmlPlay.make(testApp(watched, counts), props);

describe("the running app", () => {
    it("shows live counts for the photo on top of the deck only", () => {
        const watched: Array<string> = [];
        return play(
            "/",
            Effect.gen(function* () {
                const app = yield* mount(homeProps(), watched, {
                    [photoA.key]: 7,
                    [photoB.key]: 9,
                });
                yield* app.expect(Locator.className("heart-number")).toHaveText("7");
                expect(watched).toEqual([photoA.key]);
                yield* app.click(HtmlLocator.role("button", { name: "Skip this cat" }));
                yield* app.expect(Locator.className("heart-number")).toHaveText("9");
                expect(watched).toEqual([photoA.key, photoB.key]);
            }),
        );
    });

    it("dismisses the toast after 3.2 seconds", () =>
        play(
            "/",
            Effect.gen(function* () {
                const app = yield* mount(homeProps(), []);
                yield* app.click(HtmlLocator.role("button", { name: "Heart this cat" }));
                yield* app.expect(HtmlLocator.role("status")).toHaveText("Slow down, tiger.");
                yield* TestClock.adjust("3199 millis");
                yield* app.expect(HtmlLocator.role("status")).toExist();
                yield* TestClock.adjust("1 millis");
                yield* app.expect(HtmlLocator.role("status")).toBeAbsent();
            }),
        ));

    it("moves comment times on with the minute clock", () =>
        play(
            "/photos/123456789012345678",
            Effect.gen(function* () {
                const app = yield* mount(photoProps([comment(1, "First")]), []);
                yield* app.expect(Locator.tag("time")).toHaveText("just now");
                yield* TestClock.adjust("2 minutes");
                yield* app.expect(Locator.tag("time")).toHaveText("2m ago");
            }),
        ));

    it("loads the page the Router navigates to", () =>
        play(
            "/",
            Effect.gen(function* () {
                const app = yield* mount(homeProps(), []);
                const router = yield* Router.Router;
                yield* router.navigate("/top");
                yield* app.expect(HtmlLocator.role("heading", { name: "Top cats" })).toExist();
                yield* app.expect(Locator.tag("li")).toHaveCount(2);
                yield* app
                    .expect(HtmlLocator.role("link", { name: "Top cats" }))
                    .toHaveAttribute("aria-current", "page");
                expect(app.root.head().title).toBe("Top cats · Jake's Cats");
            }),
        ));
});
