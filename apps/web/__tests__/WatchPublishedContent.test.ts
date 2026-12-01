import { DEFAULT_SITE_CONTENT } from "@artisann-port/portfolio-domain/content";
import { Query } from "@effect/ui";
import { Clock, Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";
import { PublishedContentFeed } from "../src/content/services/PublishedContentFeed.ts";
import type { PublishedState } from "../src/domain/Content.ts";
import { WatchPublishedContent } from "../src/queries/WatchPublishedContent.ts";

const state = (revision: number): PublishedState => ({
    content: { ...DEFAULT_SITE_CONTENT, updatedAt: `2026-11-1${revision}T00:00:00.000Z` },
    revision,
});

describe("WatchPublishedContent", () => {
    it("reopens a failed watch every 5 seconds and never goes back to an older revision", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const opens: Array<number> = [];

                const sessions = [
                    Stream.make(state(2)).pipe(Stream.concat(Stream.fail("closed"))),
                    Stream.make(state(1)).pipe(Stream.concat(Stream.die("socket lost"))),
                    Stream.make(state(3)).pipe(Stream.concat(Stream.never)),
                ];

                const feed = Layer.succeed(PublishedContentFeed, {
                    watch: Stream.unwrap(
                        Effect.map(Clock.currentTimeMillis, (now) => {
                            opens.push(now);

                            return sessions[opens.length - 1] ?? Stream.never;
                        }),
                    ),
                });

                yield* Effect.gen(function* () {
                    const open = yield* WatchPublishedContent;

                    const watched = yield* open({}).pipe(
                        Stream.take(2),
                        Stream.runCollect,
                        Effect.forkChild,
                    );

                    yield* TestClock.adjust("4999 millis");
                    expect(opens).toEqual([0]);
                    yield* TestClock.adjust("1 millis");
                    expect(opens).toEqual([0, 5000]);
                    yield* TestClock.adjust("5 seconds");
                    expect(opens).toEqual([0, 5000, 10_000]);
                    expect(yield* Fiber.join(watched)).toEqual([state(2), state(3)]);
                }).pipe(
                    Effect.provide(
                        Layer.mergeAll(WatchPublishedContent.layer, Query.layer()).pipe(
                            Layer.provide(feed),
                        ),
                    ),
                );
            }).pipe(Effect.provide(TestClock.layer())),
        ));
});
