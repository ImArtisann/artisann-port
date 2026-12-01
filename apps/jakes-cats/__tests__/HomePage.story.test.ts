import { Component, Subscription } from "@effect/ui";
import { Story } from "@effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { CatsApiFailure } from "../src/domain/ApiFailure.ts";
import type { DeckPhoto } from "../src/domain/Contracts.ts";
import type { Hearts } from "../src/domain/Heart.ts";
import {
    ExitCard,
    HomePageEvents,
    HomePageMessage,
    HomePageNoDeps,
    ReloadDeck,
} from "../src/pages/HomePage.ts";
import { photoA, photoB, run } from "./fixtures.ts";

const start = (photos: ReadonlyArray<DeckPhoto> = [photoA, photoB], hearts: Hearts = {}) =>
    Effect.map(Story.make(HomePageNoDeps, { visit: 0, hearts, announcement: "" }), (s) =>
        s.loaded("deck", { photos }).emitted(HomePageEvents.Loaded({ status: "Shown" })),
    );

describe("the deck", () => {
    it("animates one card at a time and asks to heart a right swipe", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(HomePageMessage.RequestedSwipe({ direction: "right" })).expectExact(
                    ExitCard.make({ direction: "right", turn: 0 }),
                );
                // A second swipe while the card leaves is ignored.
                s.keepPending(ExitCard).send(HomePageMessage.RequestedSwipe({ direction: "left" }));
                expect(s.pending).toHaveLength(1);
                s.resolve(
                    ExitCard,
                    HomePageMessage.CompletedExitCard({ direction: "right", turn: 0 }),
                ).emitted(HomePageEvents.RequestedHeart({ photo: photoA }));
                expect(s.model).toMatchObject({ index: 1, busy: false });
            }),
        ));

    it("skips a hearted card without asking for another heart", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start([photoA, photoB], {
                    [photoA.key]: { pending: 1, hearted: false, likes: 0 },
                });

                s.send(HomePageMessage.RequestedSwipe({ direction: "right" }))
                    .resolve(
                        ExitCard,
                        HomePageMessage.CompletedExitCard({ direction: "right", turn: 0 }),
                    )
                    .expectNone();
                expect(s.current.emitted).toEqual([]);
                expect(s.model.index).toBe(1);
            }),
        ));

    it("ignores an exit that finished for another card", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                s.send(HomePageMessage.RequestedSwipe({ direction: "left" }))
                    .keepPending(ExitCard)
                    .send(HomePageMessage.CompletedExitCard({ direction: "left", turn: 3 }));
                expect(s.model).toMatchObject({ index: 0, busy: true });
                s.resolve(
                    ExitCard,
                    HomePageMessage.CompletedExitCard({ direction: "left", turn: 0 }),
                );
                expect(s.model).toMatchObject({ index: 1, busy: false });
            }),
        ));

    it("watches live counts for the card on top only, and reports them", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start();
                expect(s.subscriptions).toEqual([Subscription.keyOf("counts", photoA.key)]);
                s.subscription(
                    Subscription.keyOf("counts", photoA.key),
                    HomePageMessage.ChangedPhotoCount({ key: photoA.key, likes: 9 }),
                ).emitted(HomePageEvents.Counted({ key: photoA.key, likes: 9 }));
                s.send(HomePageMessage.RequestedSwipe({ direction: "left" })).resolve(
                    ExitCard,
                    HomePageMessage.CompletedExitCard({ direction: "left", turn: 0 }),
                );
                expect(s.subscriptions).toEqual([Subscription.keyOf("counts", photoB.key)]);
            }),
        ));

    it("asks for the deck again after a failure", () =>
        run(
            Effect.gen(function* () {
                const s = yield* Story.make(HomePageNoDeps, {
                    visit: 2,
                    hearts: {},
                    announcement: "",
                });

                s.loadFailed(
                    "deck",
                    new CatsApiFailure({ status: 503, message: "Deck unavailable" }),
                ).emitted(HomePageEvents.Loaded({ status: "Failed" }));
                expect(s.subscriptions).toEqual([]);
                s.send(HomePageMessage.ClickedRetry())
                    .expectExact(ReloadDeck.make({ visit: 2 }))
                    .emitted(HomePageEvents.Retried())
                    .resolve(ReloadDeck, Component.noop);
            }),
        ));
});
