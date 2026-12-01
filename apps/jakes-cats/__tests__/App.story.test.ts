import { Component, Subscription } from "@effect/ui";
import { Story } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import {
    AppNoDeps,
    ExitCard,
    HeartPhoto,
    LoadPage,
    PostComment,
    ReadHeart,
    RestoreScroll,
} from "../src/App.ts";
import { AppMessage, type AppProps } from "../src/app-state.ts";
import { MAX_COMMENTS_PER_PHOTO } from "../src/contracts.ts";
import {
    comment,
    homePage,
    homeProps,
    homeRoute,
    photoA,
    photoB,
    photoProps,
    run,
    topPage,
    topRoute,
} from "./app-fixtures.ts";

const start = (props: AppProps) =>
    Effect.map(Story.make(AppNoDeps, props), (s) =>
        s
            .expectExact(RestoreScroll.make({ target: "Initial" }))
            .resolve(RestoreScroll, Component.noop),
    );

const unavailable = "Request unavailable";

describe("hearts", () => {
    it("counts a heart at once and keeps the stored count", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps([photoA]));
                s.send(AppMessage.ClickedHeart()).expectExact(HeartPhoto.make({ key: photoA.key }));
                expect(s.model.page.photos).toEqual([{ ...photoA, hearted: true, likes: 2 }]);
                s.resolve(
                    HeartPhoto,
                    AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 5 }),
                );
                expect(s.model.page.photos).toEqual([{ ...photoA, hearted: true, likes: 5 }]);
                expect(s.model.pendingHearts).toEqual({});
                expect(s.model.announcement).toBe("Hearted. 5 hearts so far.");
                // A second heart for a hearted photo sends nothing.
                s.send(AppMessage.ClickedHeart()).expectNone();
            }),
        ));

    it("undoes a heart the server refused and keeps newer counts", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps([photoA]));
                s.send(AppMessage.ClickedHeart())
                    .keepPending(HeartPhoto)
                    .send(AppMessage.ChangedPhotoCount({ key: photoA.key, likes: 3 }))
                    .resolve(
                        HeartPhoto,
                        AppMessage.FailedHeartPhoto({
                            key: photoA.key,
                            message: "Slow down, tiger.",
                            uncertain: false,
                        }),
                    );
                expect(s.model.page.photos).toEqual([{ ...photoA, likes: 3 }]);
                expect(s.model.toast).toBe("Slow down, tiger.");
                expect(s.model.pendingHearts).toEqual({});
            }),
        ));

    it("keeps an uncertain heart pending and reads it back instead of undoing it", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps([photoA]));
                s.send(AppMessage.ClickedHeart()).resolve(
                    HeartPhoto,
                    AppMessage.FailedHeartPhoto({
                        key: photoA.key,
                        message: unavailable,
                        uncertain: true,
                    }),
                );
                s.expectExact(ReadHeart.make({ key: photoA.key, message: unavailable }));
                expect(s.model.page.photos).toEqual([{ ...photoA, hearted: true, likes: 2 }]);
                expect(s.model.toast).toBeNull();
                // A count alone cannot settle the uncertainty.
                s.keepPending(ReadHeart).send(
                    AppMessage.ChangedPhotoCount({ key: photoA.key, likes: 2 }),
                );
                expect(Object.keys(s.model.pendingHearts)).toEqual([photoA.key]);
                s.resolve(
                    ReadHeart,
                    AppMessage.SucceededReadHeart({
                        key: photoA.key,
                        hearted: true,
                        likes: 2,
                        message: unavailable,
                    }),
                );
                expect(s.model.page.photos).toEqual([{ ...photoA, hearted: true, likes: 2 }]);
                expect(s.model.pendingHearts).toEqual({});
                expect(s.model.toast).toBeNull();
            }),
        ));

    it("drops an uncertain heart the read-back did not find, without lowering newer counts", () =>
        run(
            Effect.gen(function* () {
                const missing = yield* start(homeProps([photoA]));
                missing
                    .send(AppMessage.ClickedHeart())
                    .resolve(
                        HeartPhoto,
                        AppMessage.FailedHeartPhoto({
                            key: photoA.key,
                            message: unavailable,
                            uncertain: true,
                        }),
                    )
                    .resolve(
                        ReadHeart,
                        AppMessage.SucceededReadHeart({
                            key: photoA.key,
                            hearted: false,
                            likes: 4,
                            message: unavailable,
                        }),
                    );
                // Other visitors' hearts from the read-back stay.
                expect(missing.model.page.photos).toEqual([{ ...photoA, likes: 4 }]);
                expect(missing.model.toast).toBe(unavailable);

                const newer = yield* start(homeProps([photoA]));
                newer
                    .send(AppMessage.ClickedHeart())
                    .resolve(
                        HeartPhoto,
                        AppMessage.FailedHeartPhoto({
                            key: photoA.key,
                            message: unavailable,
                            uncertain: true,
                        }),
                    )
                    .keepPending(ReadHeart)
                    .send(AppMessage.ChangedPhotoCount({ key: photoA.key, likes: 5 }))
                    .resolve(
                        ReadHeart,
                        AppMessage.SucceededReadHeart({
                            key: photoA.key,
                            hearted: false,
                            likes: 4,
                            message: unavailable,
                        }),
                    );
                expect(newer.model.page.photos).toEqual([{ ...photoA, likes: 5 }]);

                const unread = yield* start(homeProps([photoA]));
                unread
                    .send(AppMessage.ClickedHeart())
                    .resolve(
                        HeartPhoto,
                        AppMessage.FailedHeartPhoto({
                            key: photoA.key,
                            message: unavailable,
                            uncertain: true,
                        }),
                    )
                    .resolve(
                        ReadHeart,
                        AppMessage.FailedReadHeart({ key: photoA.key, message: unavailable }),
                    );
                expect(unread.model.page.photos).toEqual([photoA]);
                expect(unread.model.toast).toBe(unavailable);
            }),
        ));

    it("never lowers a confirmed count when an older count arrives", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps([photoA]));
                s.send(AppMessage.ClickedHeart())
                    .resolve(
                        HeartPhoto,
                        AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 3 }),
                    )
                    .send(AppMessage.ChangedPhotoCount({ key: photoA.key, likes: 2 }));
                expect(s.model.page.photos).toEqual([{ ...photoA, hearted: true, likes: 3 }]);
            }),
        ));

    it("keeps a heart confirmed during a page load that returns the pre-heart photo", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps([photoA]));
                s.send(AppMessage.ClickedHeart())
                    .keepPending(HeartPhoto)
                    .send(AppMessage.ChangedRoute({ route: homeRoute, restoring: false }))
                    .resolve(
                        HeartPhoto,
                        AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 2 }),
                    )
                    .resolve(
                        LoadPage,
                        AppMessage.CompletedLoadPage({ generation: 1, page: homePage([photoA]) }),
                    )
                    .resolve(RestoreScroll, Component.noop);
                expect(s.model.page.photos).toEqual([{ ...photoA, hearted: true, likes: 2 }]);
                expect(s.model.pendingHearts).toEqual({});
            }),
        ));
});

describe("live counts", () => {
    it("watches only the photo on top of the deck", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps());
                expect(s.subscriptions).toContain(Subscription.keyOf("counts", photoA.key));
                expect(s.subscriptions).not.toContain(Subscription.keyOf("counts", photoB.key));
                s.subscription(
                    Subscription.keyOf("counts", photoA.key),
                    AppMessage.ChangedPhotoCount({ key: photoA.key, likes: 9 }),
                );
                expect(s.model.page.photos[0]?.likes).toBe(9);
                s.send(AppMessage.RequestedSwipe({ direction: "left" })).resolve(
                    ExitCard,
                    AppMessage.CompletedExitCard({ direction: "left", generation: 0, turn: 0 }),
                );
                expect(s.subscriptions).toContain(Subscription.keyOf("counts", photoB.key));
                expect(s.subscriptions).not.toContain(Subscription.keyOf("counts", photoA.key));
                // Nothing is watched while a page loads.
                s.send(AppMessage.ChangedRoute({ route: topRoute, restoring: false }));
                expect(s.subscriptions.some((key) => key.startsWith("counts"))).toBe(false);
                s.resolve(
                    LoadPage,
                    AppMessage.CompletedLoadPage({ generation: 1, page: topPage([]) }),
                ).resolve(RestoreScroll, Component.noop);
            }),
        ));
});

describe("swipes", () => {
    it("animates one card at a time and hearts a right swipe", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps());
                s.send(AppMessage.RequestedSwipe({ direction: "right" })).expectExact(
                    ExitCard.make({ direction: "right", generation: 0, turn: 0 }),
                );
                // A second swipe while the card leaves is ignored.
                s.keepPending(ExitCard).send(AppMessage.RequestedSwipe({ direction: "left" }));
                expect(s.pending).toHaveLength(1);
                s.resolve(
                    ExitCard,
                    AppMessage.CompletedExitCard({ direction: "right", generation: 0, turn: 0 }),
                ).expectExact(HeartPhoto.make({ key: photoA.key }));
                expect(s.model).toMatchObject({ index: 1, busy: false });
                s.resolve(
                    HeartPhoto,
                    AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 2 }),
                );
            }),
        ));

    it("ignores an exit that finished for another card", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps());
                s.send(AppMessage.RequestedSwipe({ direction: "left" }))
                    .keepPending(ExitCard)
                    .send(
                        AppMessage.CompletedExitCard({ direction: "left", generation: 0, turn: 3 }),
                    );
                expect(s.model).toMatchObject({ index: 0, busy: true });
                s.resolve(
                    ExitCard,
                    AppMessage.CompletedExitCard({ direction: "left", generation: 0, turn: 0 }),
                );
                expect(s.model).toMatchObject({ index: 1, busy: false });
            }),
        ));
});

describe("comments", () => {
    it("posts the trimmed draft and clears it", () =>
        run(
            Effect.gen(function* () {
                const posted = comment(7, "Nice cat");
                const s = yield* start(photoProps([comment(1, "First")]));
                s.send(AppMessage.UpdatedCommentDraft({ body: " Nice cat " }))
                    .send(AppMessage.SubmittedComment())
                    .expectExact(
                        PostComment.make({
                            key: photoA.key,
                            submitted: " Nice cat ",
                            generation: 0,
                        }),
                    );
                expect(s.model.sending).toBe(true);
                s.resolve(
                    PostComment,
                    AppMessage.SucceededPostComment({
                        generation: 0,
                        submitted: " Nice cat ",
                        comment: posted,
                    }),
                );
                expect(s.model).toMatchObject({ sending: false, draft: "" });
                expect(s.model.page.detail?.comments.map(({ id }) => id)).toEqual([7, 1]);
            }),
        ));

    it("keeps at most the newest comments a photo page loads", () =>
        run(
            Effect.gen(function* () {
                const existing = Array.from({ length: MAX_COMMENTS_PER_PHOTO }, (_, index) =>
                    comment(index, `Comment ${index}`),
                );
                const s = yield* start(photoProps(existing));
                s.send(AppMessage.UpdatedCommentDraft({ body: "Newest" }))
                    .send(AppMessage.SubmittedComment())
                    .resolve(
                        PostComment,
                        AppMessage.SucceededPostComment({
                            generation: 0,
                            submitted: "Newest",
                            comment: comment(1000, "Newest"),
                        }),
                    );
                const comments = s.model.page.detail?.comments ?? [];
                expect(comments).toHaveLength(MAX_COMMENTS_PER_PHOTO);
                expect(comments[0]?.id).toBe(1000);
            }),
        ));

    it("shows why a post failed and keeps the draft", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(photoProps());
                s.send(AppMessage.UpdatedCommentDraft({ body: "Hi" }))
                    .send(AppMessage.SubmittedComment())
                    .resolve(
                        PostComment,
                        AppMessage.FailedPostComment({
                            generation: 0,
                            message: "Comment is too long",
                        }),
                    );
                expect(s.model).toMatchObject({
                    sending: false,
                    draft: "Hi",
                    toast: "Comment is too long",
                });
            }),
        ));

    it("ignores a post result from a page the visitor left", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(photoProps());
                s.send(AppMessage.UpdatedCommentDraft({ body: "Hi" }))
                    .send(AppMessage.SubmittedComment())
                    .keepPending(PostComment)
                    .send(AppMessage.ChangedRoute({ route: homeRoute, restoring: false }))
                    .resolve(
                        PostComment,
                        AppMessage.FailedPostComment({
                            generation: 0,
                            message: "Comment is too long",
                        }),
                    );
                expect(s.model).toMatchObject({ generation: 1, toast: null, sending: false });
                s.resolve(
                    LoadPage,
                    AppMessage.CompletedLoadPage({ generation: 1, page: homePage([]) }),
                ).resolve(RestoreScroll, Component.noop);
            }),
        ));
});

describe("navigation", () => {
    it("loads the new route and returns to the saved position on back", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps());
                s.send(AppMessage.ChangedRoute({ route: topRoute, restoring: true })).expectExact(
                    LoadPage.make({ route: topRoute, generation: 1 }),
                );
                expect(s.model.page).toMatchObject({ kind: "Top", phase: "Loading", path: "/top" });
                s.resolve(
                    LoadPage,
                    AppMessage.CompletedLoadPage({ generation: 1, page: topPage([photoA]) }),
                ).expectExact(RestoreScroll.make({ target: "Saved" }));
                s.resolve(RestoreScroll, Component.noop);
                expect(s.model.page).toEqual(topPage([photoA]));
            }),
        ));

    it("keeps only the latest of overlapping page loads", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps());
                s.send(AppMessage.ChangedRoute({ route: topRoute, restoring: false }))
                    .keepPending(LoadPage)
                    .send(AppMessage.ChangedRoute({ route: homeRoute, restoring: false }))
                    .resolve(
                        LoadPage,
                        AppMessage.CompletedLoadPage({ generation: 1, page: topPage([photoA]) }),
                    );
                expect(s.model.page).toMatchObject({ kind: "Home", phase: "Loading" });
                s.resolve(
                    LoadPage,
                    AppMessage.CompletedLoadPage({ generation: 2, page: homePage([photoB]) }),
                ).resolve(RestoreScroll.make({ target: "Top" }), Component.noop);
                expect(s.model.page).toEqual(homePage([photoB]));
            }),
        ));

    it("retries a failed page and clears failed images on a new page", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start({
                    route: topRoute,
                    initialPage: { ...topPage([]), phase: "Failed" },
                });
                s.send(AppMessage.FailedImage({ key: photoA.key }))
                    .send(AppMessage.ClickedRetry())
                    .expectExact(LoadPage.make({ route: topRoute, generation: 1 }));
                expect(s.model.failedImages).toEqual([]);
                s.resolve(
                    LoadPage,
                    AppMessage.CompletedLoadPage({ generation: 1, page: topPage([]) }),
                ).resolve(RestoreScroll, Component.noop);
            }),
        ));
});
