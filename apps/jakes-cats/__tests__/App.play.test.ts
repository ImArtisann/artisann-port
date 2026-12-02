import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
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
import {
    AppMessage,
    AppNoDeps,
    EnterEntry,
    HeartPhoto,
    ReadHeart,
    RestoreScroll,
} from "../src/App.ts";
import { CommentWriter } from "../src/comments/services/CommentWriter.ts";
import {
    MAX_COMMENTS_PER_PHOTO,
    type DeckPayload,
    type LeaderboardPayload,
    type PhotoComment,
    type PhotoDetail,
} from "../src/domain/Contracts.ts";
import { CatsApi as CatsJsonApi } from "../src/photos/services/CatsApi.ts";
import { PhotoCountsFeed } from "../src/photos/services/PhotoCountsFeed.ts";
import { AppRoute, resolveAppUrl, routerUrl } from "../src/routes.ts";
import { ScrollMemory } from "../src/scroll/services/ScrollMemory.ts";
import { comment, homeRoute, ID_A, photoA, photoB, photoRoute, topRoute } from "./fixtures.ts";

/** Comment posts the fake backend saw, and the write it holds until `release`. */
interface Comments {
    readonly fetched: ReadonlyArray<PhotoComment>;
    readonly posted: Array<unknown>;
    readonly release: Effect.Effect<void>;
    readonly written: Deferred.Deferred<void>;
}

const comments = (
    fetched: ReadonlyArray<PhotoComment> = [comment(1, "First")],
    release: Effect.Effect<void> = Effect.void,
): Comments => ({
    fetched,
    posted: [],
    release,
    written: Deferred.makeUnsafe<void>(),
});

/** Stores a posted comment once `release` lets it through. */
const storeComment = (request: HttpClientRequest.HttpClientRequest, store: Comments) =>
    HttpClientRequest.toWeb(request).pipe(
        Effect.flatMap((native) => Effect.promise(() => native.json())),
        Effect.tap((input) => Effect.sync(() => store.posted.push(input))),
        Effect.tap(() => store.release),
        Effect.map(() =>
            HttpClientResponse.fromWeb(
                request,
                Response.json({ comment: { ...comment(1000, "Nice cat"), mine: true } }),
            ),
        ),
        Effect.tap(() => Deferred.succeed(store.written, undefined)),
        Effect.orDie,
    );

/** The Cats API as the pages fetch it, at a fixed origin. */
const backend = (store: Comments = comments()) =>
    HttpClient.make((request, url) => {
        const body = (payload: DeckPayload | LeaderboardPayload | PhotoDetail) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(payload)));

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
                return body({ photo: photoA, comments: store.fetched });
            case "/api/comments":
                return storeComment(request, store);
            default:
                return Effect.succeed(
                    HttpClientResponse.fromWeb(request, new Response(null, { status: 404 })),
                );
        }
    }).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://jakes.cat")));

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

/** A backend that refuses every heart. */
const refusingHearts = HeartPhoto.toLayer(({ key }) =>
    Effect.succeed(
        AppMessage.FailedHeartPhoto({
            key,
            message: "Slow down, tiger.",
            uncertain: false,
        }),
    ),
);

/** The app with real pages and comment writes over the backend, `hearts`, and `counts`. */
const testApp = (counts: Counts, hearts: Layer.Layer<HeartPhoto> = refusingHearts) =>
    AppNoDeps.pipe(
        Component.provide(
            Layer.mergeAll(
                hearts,
                CommentWriter.layer.pipe(Layer.provide(CatsJsonApi.layer)),
                ReadHeart.toLayer(() => Effect.die("ReadHeart is not part of these plays")),
                RestoreScroll.toLayer(() => Effect.void),
                EnterEntry.toLayer(() => Effect.void),
                Layer.succeed(ScrollMemory, {
                    track: Stream.never,
                    enter: Effect.void,
                    restore: () => Effect.void,
                }),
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
    api: HttpClient.HttpClient = backend(),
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

const mount = (
    route: AppRoute,
    counts: Counts = fixedCounts([]),
    hearts: Layer.Layer<HeartPhoto> = refusingHearts,
) => HtmlPlay.make(testApp(counts, hearts), { route });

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

    it("counts an in-flight heart on a leaderboard fetched before it stored", () =>
        play(
            "/",
            Effect.gen(function* () {
                const stored = yield* Deferred.make<void>();

                const app = yield* mount(
                    homeRoute,
                    fixedCounts([]),
                    HeartPhoto.toLayer(({ key }) =>
                        Deferred.await(stored).pipe(
                            Effect.as(AppMessage.SucceededHeartPhoto({ key, likes: 3 })),
                        ),
                    ),
                );

                const router = yield* Router.Router;

                yield* app.click(HtmlLocator.role("button", { name: "Heart this cat" }));
                yield* router.navigate("/top");
                // The leaderboard still holds the count from before the heart.
                yield* app.expect(Locator.text("♥ 2")).toExist();
                yield* Deferred.succeed(stored, undefined);
                yield* app.expect(Locator.text("♥ 3")).toExist();
                yield* app.expect(Locator.tag("li")).toHaveCount(2);
            }),
        ));
});

describe("comments", () => {
    it("posts the trimmed comment and keeps the newest comments", () => {
        const fetched = Array.from({ length: MAX_COMMENTS_PER_PHOTO }, (_, index) =>
            comment(MAX_COMMENTS_PER_PHOTO - index, `Comment ${MAX_COMMENTS_PER_PHOTO - index}`),
        );

        const store = comments(fetched);

        return play(
            `/photos/${ID_A}`,
            Effect.gen(function* () {
                const app = yield* mount(photoRoute);

                yield* app.type(
                    HtmlLocator.role("textbox", { name: "Add a comment" }),
                    " Nice cat ",
                );
                yield* app.click(HtmlLocator.role("button", { name: "Post comment" }));
                yield* app.expect(Locator.text("You")).toExist();
                expect(store.posted).toEqual([{ key: photoA.key, body: "Nice cat" }]);

                const items = app.root.all(
                    Locator.inside(
                        HtmlLocator.role("list", { name: "Comments" }),
                        Locator.tag("li"),
                    ),
                );

                expect(items).toHaveLength(MAX_COMMENTS_PER_PHOTO);
                expect(items.map((item) => Locator.textOf(item)).slice(0, 2)).toEqual([
                    expect.stringContaining("Nice cat"),
                    expect.stringContaining(`Comment ${MAX_COMMENTS_PER_PHOTO}`),
                ]);
                // The oldest fetched comment makes room for the new one.
                yield* app.expect(Locator.text("Comment 1", { exact: true })).toBeAbsent();
                yield* app.expect(Locator.text("Comment 2", { exact: true })).toExist();
            }),
            backend(store),
        );
    });

    it("finishes a comment write after the visitor leaves the page, and leaves the new page alone", () => {
        const released = Deferred.makeUnsafe<void>();
        const store = comments([comment(1, "First")], Deferred.await(released));

        return play(
            `/photos/${ID_A}`,
            Effect.gen(function* () {
                const app = yield* mount(photoRoute);
                const router = yield* Router.Router;

                yield* app.type(HtmlLocator.role("textbox", { name: "Add a comment" }), "Hi");
                yield* app.click(HtmlLocator.role("button", { name: "Post comment" }));
                yield* app.expect(HtmlLocator.role("button", { name: "Posting…" })).toExist();
                yield* router.navigate("/top");
                yield* app.expect(HtmlLocator.role("heading", { name: "Top cats" })).toExist();
                yield* Deferred.succeed(released, undefined);
                yield* Deferred.await(store.written);
                expect(store.posted).toEqual([{ key: photoA.key, body: "Hi" }]);
                yield* app.expect(HtmlLocator.role("status")).toBeAbsent();
                yield* app.expect(Locator.tag("li")).toHaveCount(2);
            }),
            backend(store),
        );
    });
});
