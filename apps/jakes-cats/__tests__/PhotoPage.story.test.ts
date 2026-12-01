import { Component } from "@effect/ui";
import { Story } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { MAX_COMMENTS_PER_PHOTO, type PhotoComment } from "../src/domain/Contracts.ts";
import {
    PhotoPageEvents,
    PhotoPageMessage,
    PhotoPageNoDeps,
    PostComment,
    ReloadPhoto,
} from "../src/pages/photos/PhotoPage.ts";
import { comment, ID_A, photoA, run } from "./fixtures.ts";

const start = (comments: ReadonlyArray<PhotoComment> = []) =>
    Effect.map(
        Story.make(PhotoPageNoDeps, { id: ID_A, visit: 0, hearts: {}, announcement: "" }),
        (s) =>
            s
                .loaded("photo", { detail: { photo: photoA, comments }, loadedAt: 0 })
                .emitted(PhotoPageEvents.Loaded()),
    );

describe("comments", () => {
    it("posts the trimmed draft and clears it", () =>
        run(
            Effect.gen(function* () {
                const posted = comment(7, "Nice cat");
                const s = yield* start([comment(1, "First")]);
                s.send(PhotoPageMessage.UpdatedCommentDraft({ body: " Nice cat " }))
                    .send(PhotoPageMessage.SubmittedComment())
                    .expectExact(PostComment.make({ key: photoA.key, submitted: " Nice cat " }));
                expect(s.model.sending).toBe(true);
                s.resolve(
                    PostComment,
                    PhotoPageMessage.SucceededPostComment({
                        submitted: " Nice cat ",
                        comment: posted,
                    }),
                );
                expect(s.model).toMatchObject({ sending: false, draft: "", posted: [posted] });
            }),
        ));

    it("keeps a draft the visitor changed while it posted", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(PhotoPageMessage.UpdatedCommentDraft({ body: "Hi" }))
                    .send(PhotoPageMessage.SubmittedComment())
                    .keepPending(PostComment)
                    .send(PhotoPageMessage.UpdatedCommentDraft({ body: "Hi there" }))
                    .resolve(
                        PostComment,
                        PhotoPageMessage.SucceededPostComment({
                            submitted: "Hi",
                            comment: comment(8, "Hi"),
                        }),
                    );
                expect(s.model.draft).toBe("Hi there");
            }),
        ));

    it("reports why a post failed and keeps the draft", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(PhotoPageMessage.UpdatedCommentDraft({ body: "Hi" }))
                    .send(PhotoPageMessage.SubmittedComment())
                    .resolve(
                        PostComment,
                        PhotoPageMessage.FailedPostComment({ message: "Comment is too long" }),
                    )
                    .emitted(PhotoPageEvents.Refused({ message: "Comment is too long" }));
                expect(s.model).toMatchObject({ sending: false, draft: "Hi" });
            }),
        ));

    it("sends no empty draft and no second post while one is sending", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(PhotoPageMessage.UpdatedCommentDraft({ body: "   " }))
                    .send(PhotoPageMessage.SubmittedComment())
                    .expectNone()
                    .send(PhotoPageMessage.UpdatedCommentDraft({ body: "Hi" }))
                    .send(PhotoPageMessage.SubmittedComment())
                    .keepPending(PostComment)
                    .send(PhotoPageMessage.SubmittedComment());
                expect(s.pending).toHaveLength(1);
                s.resolve(
                    PostComment,
                    PhotoPageMessage.SucceededPostComment({
                        submitted: "Hi",
                        comment: comment(9, "Hi"),
                    }),
                );
            }),
        ));
});

describe("loading", () => {
    it("loads the photo again and counts times from the new load", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(PhotoPageMessage.Ticked({ now: 120_000 }));
                expect(s.model.now).toBe(120_000);
                s.send(PhotoPageMessage.ClickedRetry())
                    .expectExact(ReloadPhoto.make({ id: ID_A, visit: 0 }))
                    .emitted(PhotoPageEvents.Retried())
                    .resolve(ReloadPhoto, Component.noop);
                expect(s.model.now).toBeNull();
            }),
        ));
});

it("keeps at most the newest comments a photo page loads", () =>
    run(
        Effect.gen(function* () {
            const existing = Array.from({ length: MAX_COMMENTS_PER_PHOTO }, (_, index) =>
                comment(index, `Comment ${index}`),
            );

            const s = yield* start(existing);
            s.send(PhotoPageMessage.UpdatedCommentDraft({ body: "Newest" }))
                .send(PhotoPageMessage.SubmittedComment())
                .resolve(
                    PostComment,
                    PhotoPageMessage.SucceededPostComment({
                        submitted: "Newest",
                        comment: comment(1000, "Newest"),
                    }),
                );
            expect(s.model.posted.map(({ id }) => id)).toEqual([1000]);
        }),
    ));
