import { Component } from "@effect/ui";
import { Story } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import {
    AppMessage,
    AppNoDeps,
    HeartPhoto,
    ReadHeart,
    RestoreScroll,
    EnterEntry,
    type AppModel,
} from "../src/App.ts";
import type { DeckPhoto } from "../src/domain/Contracts.ts";
import { showPhoto } from "../src/domain/Heart.ts";
import { AppRoute, type AppRoute as Route } from "../src/routes.ts";
import { homeRoute, photoA, run, topRoute } from "./fixtures.ts";

const start = (route: Route = homeRoute) =>
    Effect.map(Story.make(AppNoDeps, { route }), (s) =>
        s
            .expectExact(RestoreScroll.make({ target: "Initial" }))
            .resolve(RestoreScroll, Component.noop),
    );

const unavailable = "Request unavailable";

const shown = (s: { readonly model: AppModel }, photo: DeckPhoto = photoA) =>
    showPhoto(photo, s.model.hearts);

describe("hearts", () => {
    it("counts a heart at once and keeps the stored count", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.RequestedHeart({ photo: photoA })).expectExact(
                    HeartPhoto.make({ key: photoA.key }),
                );
                expect(shown(s)).toEqual({ ...photoA, hearted: true, likes: 2 });
                s.resolve(
                    HeartPhoto,
                    AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 5 }),
                );
                expect(shown(s)).toEqual({ ...photoA, hearted: true, likes: 5 });
                expect(s.model.announcement).toBe("Hearted. 5 hearts so far.");
                // A second heart for a hearted photo sends nothing.
                s.send(AppMessage.RequestedHeart({ photo: shown(s) })).expectNone();
            }),
        ));

    it("sends one heart while one is pending", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.RequestedHeart({ photo: photoA }))
                    .keepPending(HeartPhoto)
                    .send(AppMessage.RequestedHeart({ photo: photoA }));
                expect(s.pending).toHaveLength(1);
                s.resolve(
                    HeartPhoto,
                    AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 2 }),
                );
            }),
        ));

    it("undoes a heart the server refused and keeps newer counts", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.RequestedHeart({ photo: photoA }))
                    .keepPending(HeartPhoto)
                    .send(AppMessage.CountedPhoto({ key: photoA.key, likes: 3 }))
                    .resolve(
                        HeartPhoto,
                        AppMessage.FailedHeartPhoto({
                            key: photoA.key,
                            message: "Slow down, tiger.",
                            uncertain: false,
                        }),
                    );
                expect(shown(s)).toEqual({ ...photoA, likes: 3 });
                expect(s.model.toast).toBe("Slow down, tiger.");
            }),
        ));

    it("keeps an uncertain heart pending and reads it back instead of undoing it", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.RequestedHeart({ photo: photoA })).resolve(
                    HeartPhoto,
                    AppMessage.FailedHeartPhoto({
                        key: photoA.key,
                        message: unavailable,
                        uncertain: true,
                    }),
                );
                s.expectExact(ReadHeart.make({ key: photoA.key, message: unavailable }));
                expect(shown(s)).toEqual({ ...photoA, hearted: true, likes: 2 });
                expect(s.model.toast).toBeNull();
                // A count alone cannot settle the uncertainty.
                s.keepPending(ReadHeart).send(
                    AppMessage.CountedPhoto({ key: photoA.key, likes: 2 }),
                );
                expect(s.model.hearts[photoA.key]?.pending).toBe(1);
                s.resolve(
                    ReadHeart,
                    AppMessage.SucceededReadHeart({
                        key: photoA.key,
                        hearted: true,
                        likes: 2,
                        message: unavailable,
                    }),
                );
                expect(shown(s)).toEqual({ ...photoA, hearted: true, likes: 2 });
                expect(s.model.hearts[photoA.key]?.pending).toBeNull();
                expect(s.model.toast).toBeNull();
            }),
        ));

    it("drops an uncertain heart the read-back did not find, without lowering newer counts", () =>
        run(
            Effect.gen(function* () {
                const uncertain = AppMessage.FailedHeartPhoto({
                    key: photoA.key,
                    message: unavailable,
                    uncertain: true,
                });

                const absent = AppMessage.SucceededReadHeart({
                    key: photoA.key,
                    hearted: false,
                    likes: 4,
                    message: unavailable,
                });

                const missing = yield* start();
                missing
                    .send(AppMessage.RequestedHeart({ photo: photoA }))
                    .resolve(HeartPhoto, uncertain)
                    .resolve(ReadHeart, absent);
                // Other visitors' hearts from the read-back stay.
                expect(shown(missing)).toEqual({ ...photoA, likes: 4 });
                expect(missing.model.toast).toBe(unavailable);

                const newer = yield* start();
                newer
                    .send(AppMessage.RequestedHeart({ photo: photoA }))
                    .resolve(HeartPhoto, uncertain)
                    .keepPending(ReadHeart)
                    .send(AppMessage.CountedPhoto({ key: photoA.key, likes: 5 }))
                    .resolve(ReadHeart, absent);
                expect(shown(newer)).toEqual({ ...photoA, likes: 5 });

                const unread = yield* start();
                unread
                    .send(AppMessage.RequestedHeart({ photo: photoA }))
                    .resolve(HeartPhoto, uncertain)
                    .resolve(
                        ReadHeart,
                        AppMessage.FailedReadHeart({ key: photoA.key, message: unavailable }),
                    );
                expect(shown(unread)).toEqual(photoA);
                expect(unread.model.toast).toBe(unavailable);
            }),
        ));

    it("never lowers a confirmed count when an older count arrives", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.RequestedHeart({ photo: photoA }))
                    .resolve(
                        HeartPhoto,
                        AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 3 }),
                    )
                    .send(AppMessage.CountedPhoto({ key: photoA.key, likes: 2 }));
                expect(shown(s)).toEqual({ ...photoA, hearted: true, likes: 3 });
            }),
        ));

    it("keeps a heart sent before a navigation, and shows it on a page loaded before it stored", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.RequestedHeart({ photo: photoA }))
                    .keepPending(HeartPhoto)
                    .send(AppMessage.ChangedRoute({ route: homeRoute, restoring: false }))
                    .resolve(EnterEntry, Component.noop)
                    .resolve(
                        HeartPhoto,
                        AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 2 }),
                    )
                    .send(AppMessage.LoadedPage({ status: "Shown" }))
                    .resolve(RestoreScroll, Component.noop);
                // The new page's deck still holds the photo as it was before the heart.
                expect(shown(s)).toEqual({ ...photoA, hearted: true, likes: 2 });
            }),
        ));
});

describe("navigation", () => {
    it("mounts a fresh page per navigation and returns to the saved position on back", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.ChangedRoute({ route: topRoute, restoring: true })).expectNone();
                expect(s.model).toMatchObject({ visit: 1, loading: true });
                s.send(AppMessage.LoadedPage({ status: "Shown" }))
                    .expectExact(RestoreScroll.make({ target: "Saved" }))
                    .resolve(RestoreScroll, Component.noop);
                expect(s.model.loading).toBe(false);
            }),
        ));

    it("scrolls once per load, and never for the page the server rendered", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(topRoute);
                // The page the browser adopted from the server reports its data too.
                s.send(AppMessage.LoadedPage({ status: "Shown" })).expectNone();
                s.send(AppMessage.RetriedPage())
                    .send(AppMessage.LoadedPage({ status: "Shown" }))
                    .expectExact(RestoreScroll.make({ target: "Top" }))
                    .resolve(RestoreScroll, Component.noop);
            }),
        ));

    it("scrolls at once for a page that loads nothing", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(
                    AppMessage.ChangedRoute({
                        route: AppRoute.NotFound({ params: { "*": "nope" } }),
                        restoring: false,
                    }),
                )
                    .expectExact(RestoreScroll.make({ target: "Top" }))
                    .resolve(RestoreScroll, Component.noop);
                expect(s.model.loading).toBe(false);
            }),
        ));

    it("clears the toast on a navigation", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(AppMessage.RefusedPhotoPage({ message: "Comment is too long" }));
                expect(s.model.toast).toBe("Comment is too long");
                s.send(AppMessage.ChangedRoute({ route: topRoute, restoring: false }))
                    .expectExact(EnterEntry.make())
                    .resolve(EnterEntry, Component.noop);
                expect(s.model.toast).toBeNull();
                s.send(AppMessage.LoadedPage({ status: "Shown" })).resolve(
                    RestoreScroll,
                    Component.noop,
                );
            }),
        ));
});

describe("refused hearts after a navigation", () => {
    it("keeps the count seen before the heart when a newer page shows an older count", () =>
        run(
            Effect.gen(function* () {
                const seen = { ...photoA, likes: 10 };
                const s = yield* start();
                s.send(AppMessage.RequestedHeart({ photo: seen }))
                    .keepPending(HeartPhoto)
                    .send(AppMessage.ChangedRoute({ route: homeRoute, restoring: false }))
                    .resolve(EnterEntry, Component.noop)
                    .send(AppMessage.LoadedPage({ status: "Shown" }))
                    .resolve(RestoreScroll, Component.noop)
                    .resolve(
                        HeartPhoto,
                        AppMessage.FailedHeartPhoto({
                            key: photoA.key,
                            message: "Slow down, tiger.",
                            uncertain: false,
                        }),
                    );
                // The new page's deck holds an older copy of the photo.
                expect(shown(s, { ...photoA, likes: 8 })).toEqual({ ...photoA, likes: 10 });
            }),
        ));
});

describe("page status", () => {
    it("records what the page shows, for the server's response status", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(topRoute);
                expect(s.model.status).toBe("Loading");
                // The server render and the adopted page report their data without scrolling.
                s.send(AppMessage.LoadedPage({ status: "Failed" })).expectNone();
                expect(s.model.status).toBe("Failed");
                s.send(AppMessage.RetriedPage());
                expect(s.model.status).toBe("Loading");
                s.send(AppMessage.LoadedPage({ status: "Shown" })).resolve(
                    RestoreScroll,
                    Component.noop,
                );
                expect(s.model.status).toBe("Shown");
                s.send(
                    AppMessage.ChangedRoute({
                        route: AppRoute.NotFound({ params: { "*": "nope" } }),
                        restoring: false,
                    }),
                ).resolve(RestoreScroll, Component.noop);
                expect(s.model.status).toBe("Missing");
            }),
        ));
});
