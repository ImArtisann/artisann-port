import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Socket from "effect/socket/Socket";
import { CatsApi } from "@artisann-port/cats-domain/cats.api";
import * as Domain from "@alchemy.run/domain";
import { AppMessage, AppNoDeps, HeartPhoto, ReadHeart, RestoreScroll } from "../src/App.ts";
import type { DeckPayload, LeaderboardPayload, PhotoDetail } from "../src/domain/Contracts.ts";
import { PhotoCountsFeed } from "../src/photos/services/PhotoCountsFeed.ts";
import { AppRoute, resolveAppUrl, routerUrl } from "../src/routes.ts";
import { ScrollMemory } from "../src/scroll/services/ScrollMemory.ts";
import { comment, homeRoute, ID_A, photoA, photoB, photoRoute, topRoute } from "./fixtures.ts";

/** The Cats API as the pages fetch it, at a fixed origin. */
const api = HttpClient.make((request, url) =>
    Effect.sync(() => {
        const body = (payload: DeckPayload | LeaderboardPayload | PhotoDetail) =>
            HttpClientResponse.fromWeb(request, Response.json(payload));

        switch (url.pathname) {
            case "/api/deck":
                return body({ photos: [photoA, photoB] });
            case "/api/top":
                return body({
                    entries: [
                        { rank: 1, photo: photoB },
                        { rank: 2, photo: photoA },
                    ],
                });
            case `/api/photo/${ID_A}`:
                return body({ photo: photoA, comments: [comment(1, "First")] });
            default:
                return HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }));
        }
    }),
).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://jakes.cat")));

/** A live counts feed; the real one builds its Domain client over the app's `HttpClient`. */
type Counts = Layer.Layer<PhotoCountsFeed, never, HttpClient.HttpClient>;

/** Fixed live counts, recording each key the app watches. */
const fixedCounts = (watched: Array<string>, counts: Readonly<Record<string, number>> = {}) =>
    Layer.succeed(PhotoCountsFeed, {
        watch: (key) => {
            watched.push(key);

            const likes = counts[key];

            return likes === undefined ? Stream.empty : Stream.make(likes);
        },
    });

/**
 * The real Domain client over fake sockets that stay open and silent: `log` records each live
 * read's socket opening and closing, and `opened` gates on each opening.
 */
const socketCounts = (log: Array<string>, opened: Queue.Queue<string>) => {
    let builds = 0;

    const name = (url: string) => (url.includes(encodeURIComponent(photoA.key)) ? "A" : "B");

    const layer = PhotoCountsFeed.layerWith(() =>
        CatsApi.layerClient.pipe(
            Layer.provide(Domain.protocolWebSocket("https://jakes.cat/api/domain")),
            Layer.provide([
                Layer.effect(
                    HttpClient.HttpClient,
                    Effect.sync(() => {
                        builds += 1;

                        return HttpClient.make(() => Effect.die("no calls in these plays"));
                    }),
                ),
                Layer.succeed(Socket.WebSocketConstructor, (url) => {
                    log.push(`open ${name(url)}`);
                    Queue.offerUnsafe(opened, name(url));

                    return {
                        readyState: 1,
                        addEventListener: () => undefined,
                        removeEventListener: () => undefined,
                        send: () => undefined,
                        close: () => {
                            log.push(`close ${name(url)}`);
                        },
                    };
                }),
            ]),
        ),
    );

    return { layer, builds: () => builds };
};

/** The app with real pages over `api`, a backend that refuses hearts, and `counts`. */
const testApp = (counts: Counts) =>
    AppNoDeps.pipe(
        Component.provide(
            Layer.mergeAll(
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
                RestoreScroll.toLayer(() => Effect.void),
                Layer.succeed(ScrollMemory, { track: Stream.never, restore: () => Effect.void }),
                counts,
            ),
        ),
    );

const play = <A, E>(
    url: string,
    body: Effect.Effect<
        A,
        E,
        TestHost.TestHost | Router.Router | HttpClient.HttpClient | Scope.Scope
    >,
) =>
    Effect.runPromise(
        body.pipe(
            Effect.scoped,
            Effect.provide(
                Router.memory({ routes: AppRoute, url }).pipe(
                    Layer.provideMerge(
                        Layer.mergeAll(
                            TestHost.layer().pipe(Layer.provideMerge(TestClock.layer())),
                            Layer.succeed(HttpClient.HttpClient, api),
                        ),
                    ),
                ),
            ),
        ),
    );

const mount = (route: AppRoute, counts: Counts = fixedCounts([])) =>
    HtmlPlay.make(testApp(counts), { route });

describe("the running app", () => {
    it("shows live counts for the photo on top of the deck only", () => {
        const watched: Array<string> = [];

        return play(
            "/",
            Effect.gen(function* () {
                const app = yield* mount(
                    homeRoute,
                    fixedCounts(watched, { [photoA.key]: 7, [photoB.key]: 9 }),
                );

                yield* app.expect(Locator.className("heart-number")).toHaveText("7");
                expect(watched).toEqual([photoA.key]);
                yield* app.click(HtmlLocator.role("button", { name: "Skip this cat" }));
                yield* app.expect(Locator.className("heart-number")).toHaveText("9");
                expect(watched).toEqual([photoA.key, photoB.key]);
            }),
        );
    });

    it("keeps the leaderboard the Worker rendered for a malformed query", () =>
        // A Router on another route would report a `RouteMismatch` and fail the play.
        play(
            routerUrl("/top", "?q=%"),
            Effect.gen(function* () {
                const app = yield* mount(resolveAppUrl("/top").route);

                yield* TestClock.adjust("1 minute");
                yield* app.expect(HtmlLocator.role("heading", { name: "Top cats" })).toExist();
                yield* app.expect(Locator.text("That cat wandered off.")).toBeAbsent();
            }),
        ));

    it("shares one Domain client across photos and closes each photo's socket before the next", () => {
        const log: Array<string> = [];

        return play(
            "/",
            Effect.gen(function* () {
                const opened = yield* Queue.unbounded<string>();
                const counts = socketCounts(log, opened);
                const app = yield* mount(homeRoute, counts.layer);

                expect(yield* Queue.take(opened)).toBe("A");
                yield* app.click(HtmlLocator.role("button", { name: "Skip this cat" }));
                expect(yield* Queue.take(opened)).toBe("B");

                const router = yield* Router.Router;

                yield* router.navigate(`/photos/${ID_A}`);
                yield* app.expect(HtmlLocator.role("heading", { name: "Comments" })).toExist();
                expect(yield* Queue.take(opened)).toBe("A");
                expect(log).toEqual(["open A", "close A", "open B", "close B", "open A"]);
                expect(counts.builds()).toBe(1);
            }),
        );
    });

    it("never builds the Domain client while no photo is on screen", () => {
        const counts = socketCounts([], Effect.runSync(Queue.unbounded<string>()));

        return play(
            "/top",
            Effect.gen(function* () {
                const app = yield* mount(topRoute, counts.layer);

                yield* app.expect(HtmlLocator.role("heading", { name: "Top cats" })).toExist();
                expect(counts.builds()).toBe(0);
            }),
        );
    });

    it("dismisses the toast after 3.2 seconds", () =>
        play(
            "/",
            Effect.gen(function* () {
                const app = yield* mount(homeRoute);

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
            `/photos/${ID_A}`,
            Effect.gen(function* () {
                const app = yield* mount(photoRoute);

                yield* app.expect(Locator.tag("time")).toHaveText("just now");
                yield* TestClock.adjust("2 minutes");
                yield* app.expect(Locator.tag("time")).toHaveText("2m ago");
            }),
        ));

    it("loads the page the Router navigates to", () =>
        play(
            "/",
            Effect.gen(function* () {
                const app = yield* mount(homeRoute);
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
