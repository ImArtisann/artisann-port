import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import type { PhotoComment } from "../src/domain/Contracts.ts";
import {
    PhotoPageEvents,
    PhotoPageMessage,
    PhotoPageNoDeps,
    PostComment,
} from "../src/pages/photos/PhotoPage.ts";
import { comment, ID_A, photoA, run } from "./fixtures.ts";

const start = (comments: ReadonlyArray<PhotoComment> = []) =>
    Effect.map(
        HtmlScene.make(PhotoPageNoDeps, { id: ID_A, visit: 0, hearts: {}, announcement: "" }),
        (s) =>
            s
                .loaded("photo", { detail: { photo: photoA, comments }, loadedAt: 0 })
                .emitted(PhotoPageEvents.Loaded({ status: "Shown" })),
    );

describe("the photo page", () => {
    it("posts a comment from the form", () =>
        run(
            Effect.gen(function* () {
                const body = HtmlLocator.role("textbox", { name: "Add a comment" });
                const s = yield* start([comment(1, "First")]);
                s.expect(HtmlLocator.role("button", { name: "Post comment" }))
                    .toBeDisabled()
                    .type(body, "Hello")
                    .expect(Locator.text("5 / 280"))
                    .toExist()
                    .click(HtmlLocator.role("button", { name: "Post comment" }))
                    .expectExact(PostComment.make({ key: photoA.key, submitted: "Hello" }))
                    .expect(HtmlLocator.role("button", { name: "Posting…" }))
                    .toBeDisabled()
                    .resolve(
                        PostComment,
                        PhotoPageMessage.SucceededPostComment({
                            submitted: "Hello",
                            comment: { ...comment(2, "Hello"), mine: true },
                        }),
                    )
                    .expect(body)
                    .toHaveValue("")
                    .expect(Locator.text("You"))
                    .toExist();
            }),
        ));

    it("asks to heart the photo from the heart button", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.click(HtmlLocator.role("button", { name: "Heart this cat" })).emitted(
                    PhotoPageEvents.RequestedHeart({ photo: photoA }),
                );
                // The root sends the heart; the page runs nothing of its own.
                expect(s.pending).toEqual([]);
            }),
        ));

    it("shows a missing photo as the 404 page", () =>
        run(
            Effect.gen(function* () {
                const s = yield* HtmlScene.make(PhotoPageNoDeps, {
                    id: ID_A,
                    visit: 0,
                    hearts: {},
                    announcement: "",
                });

                s.loaded("photo", { detail: null, loadedAt: 0 })
                    .emitted(PhotoPageEvents.Loaded({ status: "Missing" }))
                    .expect(Locator.text("That cat wandered off."))
                    .toExist();
            }),
        ));
});
