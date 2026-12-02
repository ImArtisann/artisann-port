import { Component } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { CatsApiFailure } from "../src/domain/ApiFailure.ts";
import type { DeckPhoto } from "../src/domain/Contracts.ts";
import { swipeForKey, TrackSwipes, type SwipeKey } from "../src/deck/gestures.ts";
import {
    ExitCard,
    HomePageEvents,
    HomePageMessage,
    HomePageNoDeps,
    ReloadDeck,
} from "../src/pages/HomePage.ts";
import { photoA, photoB, run } from "./fixtures.ts";

const start = (photos: ReadonlyArray<DeckPhoto> = [photoA, photoB]) =>
    Effect.map(HtmlScene.make(HomePageNoDeps, { visit: 0, hearts: {}, announcement: "" }), (s) =>
        s.loaded("deck", { photos }).emitted(HomePageEvents.Loaded({ status: "Shown" })),
    );

const skip = HtmlLocator.role("button", { name: "Skip this cat" });

/** An event target that sits inside a control, as a focused button does. */
const control = Object.assign(new EventTarget(), { closest: () => ({}) });

const press = (key: string, onControl = false): SwipeKey => ({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    target: onControl ? control : null,
});

describe("the deck", () => {
    it("swipes from the skip button and from a drag on the current card", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.expectMount(TrackSwipes())
                    .click(skip)
                    .expectExact(ExitCard.make({ direction: "left", turn: 0 }))
                    .resolve(
                        ExitCard,
                        HomePageMessage.CompletedExitCard({ direction: "left", turn: 0 }),
                    )
                    // The next card mounts its own gestures.
                    .expectMount(TrackSwipes())
                    .mounted(TrackSwipes, "right")
                    .expectExact(ExitCard.make({ direction: "right", turn: 1 }))
                    .resolve(
                        ExitCard,
                        HomePageMessage.CompletedExitCard({ direction: "right", turn: 1 }),
                    )
                    .emitted(HomePageEvents.RequestedHeart({ photo: photoB }))
                    .expectMount(TrackSwipes());
            }),
        ));

    it("links the current card to its comments", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.expectMount(TrackSwipes())
                    .expect(HtmlLocator.role("link", { name: "Comments" }))
                    .toHaveAttribute("href", "/photos/123456789012345678")
                    .expect(HtmlLocator.role("group", { name: "Cat photo deck" }))
                    .toExist();
            }),
        ));

    it("shows a hearted card as hearted, with its count", () =>
        run(
            Effect.gen(function* () {
                const s = yield* HtmlScene.make(HomePageNoDeps, {
                    visit: 0,
                    hearts: { [photoA.key]: { pending: 1, hearted: false, likes: 0 } },
                    announcement: "Hearted. 2 hearts so far.",
                });

                s.loaded("deck", { photos: [photoA] })
                    .emitted(HomePageEvents.Loaded({ status: "Shown" }))
                    .expectMount(TrackSwipes())
                    .expect(HtmlLocator.role("button", { name: "Hearted" }))
                    .toBeDisabled()
                    .expect(Locator.className("heart-number"))
                    .toHaveText("2")
                    .expect(Locator.text("Hearted. 2 hearts so far."))
                    .toExist();
            }),
        ));

    it("swipes on plain arrow keys and Enter, and leaves keys on controls alone", () => {
        expect(swipeForKey(press("ArrowLeft"))).toEqual(Option.some("left"));
        expect(swipeForKey(press("ArrowRight"))).toEqual(Option.some("right"));
        expect(swipeForKey(press("Enter"))).toEqual(Option.some("right"));
        // Enter on the focused skip button or the card's comments link activates that control.
        expect(swipeForKey(press("Enter", true))).toEqual(Option.none());
        expect(swipeForKey(press("ArrowRight", true))).toEqual(Option.none());
        expect(swipeForKey({ ...press("ArrowLeft"), metaKey: true })).toEqual(Option.none());
        expect(swipeForKey({ ...press("ArrowLeft"), altKey: true })).toEqual(Option.none());
        expect(swipeForKey({ ...press("ArrowLeft"), ctrlKey: true })).toEqual(Option.none());
        expect(swipeForKey(press("a"))).toEqual(Option.none());
    });

    it("shows a placeholder for a photo that failed to load", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start([photoA]);
                s.expectMount(TrackSwipes())
                    .fire(HtmlLocator.role("img", { name: "A cat" }), "error")
                    .expect(Locator.text("Photo unavailable"))
                    .toExist();
            }),
        ));

    it("offers to try again when the deck failed to load", () =>
        run(
            Effect.gen(function* () {
                const s = yield* HtmlScene.make(HomePageNoDeps, {
                    visit: 1,
                    hearts: {},
                    announcement: "",
                });

                s.loadFailed(
                    "deck",
                    new CatsApiFailure({ status: 503, message: "Deck unavailable" }),
                )
                    .emitted(HomePageEvents.Loaded({ status: "Failed" }))
                    .expect(Locator.text("Cats are napping"))
                    .toExist()
                    .click(HtmlLocator.role("button", { name: "Try again" }))
                    .expectExact(ReloadDeck.make({ visit: 1 }))
                    .emitted(HomePageEvents.Retried())
                    .resolve(ReloadDeck, Component.noop);
            }),
        ));
});
