import { Component } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { AppNoDeps, ExitCard, HeartPhoto, PostComment, RestoreScroll } from "../src/App.ts";
import { AppMessage, type AppProps } from "../src/app-state.ts";
import { DeckGestures, swipeForKey, type SwipeKey } from "../src/components/deck-motion.ts";
import { comment, homeProps, photoA, photoProps, run } from "./app-fixtures.ts";

const start = (props: AppProps) =>
    Effect.map(HtmlScene.make(AppNoDeps, props), (s) => s.resolve(RestoreScroll, Component.noop));

const skip = HtmlLocator.role("button", { name: "Skip this cat" });
const press = (key: string, onControl = false): SwipeKey => ({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    onControl,
});

describe("the deck", () => {
    it("swipes from the skip button and from a drag on the current card", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps());
                s.expectMount(DeckGestures())
                    .click(skip)
                    .expectExact(ExitCard.make({ direction: "left", generation: 0, turn: 0 }))
                    .resolve(
                        ExitCard,
                        AppMessage.CompletedExitCard({ direction: "left", generation: 0, turn: 0 }),
                    )
                    // The next card mounts its own gestures.
                    .expectMount(DeckGestures())
                    .mounted(DeckGestures, "right")
                    .expectExact(ExitCard.make({ direction: "right", generation: 0, turn: 1 }));
                s.resolve(
                    ExitCard,
                    AppMessage.CompletedExitCard({ direction: "right", generation: 0, turn: 1 }),
                )
                    .expectMount(DeckGestures())
                    .resolve(
                        HeartPhoto,
                        AppMessage.SucceededHeartPhoto({
                            key: "cats/223456789012345678.webp",
                            likes: 5,
                        }),
                    );
            }),
        ));

    it("links the current card to its comments", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps());
                s.expectMount(DeckGestures())
                    .expect(HtmlLocator.role("link", { name: "Comments" }))
                    .toHaveAttribute("href", "/photos/123456789012345678")
                    .expect(HtmlLocator.role("group", { name: "Cat photo deck" }))
                    .toExist();
            }),
        ));

    it("swipes on plain arrow keys and Enter, and leaves keys on controls alone", () => {
        expect(swipeForKey(press("ArrowLeft"))).toBe("left");
        expect(swipeForKey(press("ArrowRight"))).toBe("right");
        expect(swipeForKey(press("Enter"))).toBe("right");
        // Enter on the focused skip button or the card's comments link activates that control.
        expect(swipeForKey(press("Enter", true))).toBeNull();
        expect(swipeForKey(press("ArrowRight", true))).toBeNull();
        expect(swipeForKey({ ...press("ArrowLeft"), metaKey: true })).toBeNull();
        expect(swipeForKey({ ...press("ArrowLeft"), altKey: true })).toBeNull();
        expect(swipeForKey({ ...press("ArrowLeft"), ctrlKey: true })).toBeNull();
        expect(swipeForKey(press("a"))).toBeNull();
    });

    it("shows a placeholder for a photo that failed to load", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(homeProps([photoA]));
                s.expectMount(DeckGestures())
                    .fire(HtmlLocator.role("img", { name: "A cat" }), "error")
                    .expect(Locator.text("Photo unavailable"))
                    .toExist();
            }),
        ));
});

describe("the photo page", () => {
    it("posts a comment from the form", () =>
        run(
            Effect.gen(function* () {
                const body = HtmlLocator.role("textbox", { name: "Add a comment" });
                const s = yield* start(photoProps([comment(1, "First")]));
                s.expect(HtmlLocator.role("button", { name: "Post comment" }))
                    .toBeDisabled()
                    .type(body, "Hello")
                    .expect(Locator.text("5 / 280"))
                    .toExist()
                    .click(HtmlLocator.role("button", { name: "Post comment" }))
                    .expectExact(
                        PostComment.make({ key: photoA.key, submitted: "Hello", generation: 0 }),
                    )
                    .expect(HtmlLocator.role("button", { name: "Posting…" }))
                    .toBeDisabled()
                    .resolve(
                        PostComment,
                        AppMessage.SucceededPostComment({
                            generation: 0,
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

    it("hearts from the heart button and announces the count", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(photoProps());
                s.click(HtmlLocator.role("button", { name: "Heart this cat" }))
                    .expectExact(HeartPhoto.make({ key: photoA.key }))
                    .expect(HtmlLocator.role("button", { name: "Hearted" }))
                    .toBeDisabled()
                    .resolve(
                        HeartPhoto,
                        AppMessage.SucceededHeartPhoto({ key: photoA.key, likes: 2 }),
                    )
                    .expect(Locator.text("Hearted. 2 hearts so far."))
                    .toExist();
            }),
        ));

    it("shows a refused heart in the toast", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(photoProps());
                s.click(HtmlLocator.role("button", { name: "Heart this cat" }))
                    .resolve(
                        HeartPhoto,
                        AppMessage.FailedHeartPhoto({
                            key: photoA.key,
                            message: "Slow down, tiger.",
                            uncertain: false,
                        }),
                    )
                    .expect(HtmlLocator.role("status"))
                    .toHaveText("Slow down, tiger.")
                    .expect(HtmlLocator.role("button", { name: "Heart this cat" }))
                    .toBeDisabled(false);
            }),
        ));
});
