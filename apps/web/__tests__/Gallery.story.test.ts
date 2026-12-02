import { ListPhotos } from "#queries/ListPhotos";
import { Component, MessageLog, Subscription } from "@effect/ui";
import { HtmlServer } from "@effect/ui/html";
import { Story } from "@effect/ui/testing";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { GalleryNoDeps } from "../src/gallery/components/Gallery.ts";
import { GalleryMessage } from "../src/gallery/model.ts";
import { extra, firstLife, life, lifeKeys, secondLife, thirdLife } from "./gallery-photos.ts";

const shuffleKey = (generation: number, keys: readonly string[]) =>
    Subscription.keyOf("shuffle", [generation, ...keys]);

describe("Gallery", () => {
    it("ignores a shuffle that a newer fetch superseded", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const s = yield* Story.make(GalleryNoDeps, { placement: "life-desktop" });

                s.loaded("photos", life);
                expect(s.model.shuffling).toBe(true);
                expect(s.subscriptions).toContain(shuffleKey(1, lifeKeys));
                s.loaded("photos", [...life, extra]);
                expect(s.model.shuffleGeneration).toBe(2);
                expect(s.subscriptions).toContain(shuffleKey(2, [...lifeKeys, extra.key]));
                // A result the first shuffle sent before its Subscription closed.
                s.send(
                    GalleryMessage.ShuffledPhotos({
                        generation: 1,
                        keys: [...lifeKeys].reverse(),
                    }),
                );
                expect(s.model.shuffling).toBe(true);
                expect(s.model.order).toEqual([...lifeKeys, extra.key]);

                const fresh = [extra.key, ...lifeKeys];

                s.send(GalleryMessage.ShuffledPhotos({ generation: 2, keys: fresh }));
                expect(s.model.shuffling).toBe(false);
                expect(s.model.order).toEqual(fresh);
                expect(s.model.selectedKey).toEqual(Option.some(extra.key));
                expect(s.subscriptions.some((key) => key.startsWith("shuffle"))).toBe(false);
            }).pipe(Effect.scoped),
        ));

    it("renders fetched photos on the server without a Command, and navigates once hydrated", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const log = MessageLog.makeMemory();

                const rendered = yield* HtmlServer.renderToHtml(
                    GalleryNoDeps.pipe(
                        Component.provide(ListPhotos.toLayer(() => Effect.succeed(life))),
                    ),
                    { placement: "life-desktop" },
                ).pipe(Effect.provideService(MessageLog.MessageLog, log));

                expect(rendered.failures).toEqual([]);
                // The log saw the server's ReceivedPhotos update, and it dropped no Command.
                expect(log.entries().some(({ _tag }) => _tag === "Update")).toBe(true);
                expect(log.entries().filter(({ _tag }) => _tag === "CommandDropped")).toEqual([]);
                expect(rendered.html).toContain('alt="Life photo 1 of 3"');

                const server = Option.getOrThrow(Option.fromUndefinedOr(rendered.model));

                expect(server).toMatchObject({ shuffling: true, shuffleGeneration: 1 });

                // Hydration adopts the server's Model and result: no fetch and no onChange.
                const s = yield* Story.make(GalleryNoDeps, { placement: "life-desktop" });

                s.given(server, { photos: life });
                expect(s.subscriptions).toContain(shuffleKey(1, lifeKeys));

                const shuffled = [thirdLife.key, firstLife.key, secondLife.key];

                s.send(GalleryMessage.ShuffledPhotos({ generation: 1, keys: shuffled }));
                s.send(GalleryMessage.PressedArrow({ delta: 1 }));
                expect(s.model.selectedKey).toEqual(Option.some(firstLife.key));
            }).pipe(Effect.scoped),
        ));
});
