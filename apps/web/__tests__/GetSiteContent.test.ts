import { DEFAULT_SITE_CONTENT, type SiteContent } from "@artisann-port/portfolio-domain/content";
import { Query } from "effect/ui";
import { Clock, Effect, Fiber, Layer, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PublishedContentFeed } from "../src/content/services/PublishedContentFeed.ts";
import type { PublishedState } from "../src/domain/Content.ts";
import { GetSiteContent } from "../src/queries/GetSiteContent.ts";
import { PortfolioApi } from "../src/studio/content.ts";
import { scriptedHttp, unavailable } from "./scripted-http.ts";

const SAVED_CONTENT_KEY = "artisann:studio:site-content";

const contentAt = (day: number): SiteContent => ({
    ...DEFAULT_SITE_CONTENT,
    updatedAt: `2026-11-1${day}T00:00:00.000Z`,
});

const state = (revision: number): PublishedState => ({ content: contentAt(revision), revision });

const stubStorage = (initial: ReadonlyArray<readonly [string, string]>) => {
    const items = new Map(initial);

    vi.stubGlobal("localStorage", {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => {
            items.set(key, value);
        },
    });

    return items;
};

const idleFeed = Layer.succeed(PublishedContentFeed, { watch: Stream.never });

afterEach(() => vi.unstubAllGlobals());

describe("GetSiteContent", () => {
    it("follows published revisions, reopening a failed watch every 5 seconds without going back to an older one", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const items = stubStorage([]);
                const opens: Array<number> = [];

                const sessions = [
                    Stream.make(state(2)).pipe(Stream.concat(Stream.die("socket lost"))),
                    Stream.make(state(1), state(3)).pipe(Stream.concat(Stream.never)),
                ];

                const feed = Layer.succeed(PublishedContentFeed, {
                    watch: Stream.unwrap(
                        Effect.map(Clock.currentTimeMillis, (now) => {
                            opens.push(now);

                            return sessions[opens.length - 1] ?? Stream.never;
                        }),
                    ),
                });

                // The content API never answers within the test, so only the watch delivers.
                const api = PortfolioApi.layer.pipe(
                    Layer.provide([feed, scriptedHttp(() => Effect.never)]),
                );

                yield* Effect.gen(function* () {
                    const open = yield* GetSiteContent;

                    const watched = yield* open({}).pipe(
                        Stream.take(3),
                        Stream.runCollect,
                        Effect.forkChild,
                    );

                    yield* TestClock.adjust("4999 millis");
                    expect(opens).toEqual([0]);
                    yield* TestClock.adjust("1 millis");
                    expect(opens).toEqual([0, 5000]);

                    expect(yield* Fiber.join(watched)).toEqual([
                        { content: DEFAULT_SITE_CONTENT, freshness: "live" },
                        { content: contentAt(2), freshness: "live" },
                        { content: contentAt(3), freshness: "live" },
                    ]);
                    expect(JSON.parse(items.get(SAVED_CONTENT_KEY) ?? "null")).toEqual(
                        contentAt(3),
                    );
                }).pipe(
                    Effect.provide(
                        Layer.mergeAll(GetSiteContent.layer, Query.layer()).pipe(
                            Layer.provide(api),
                        ),
                    ),
                );
            }).pipe(Effect.provide(TestClock.layer())),
        ));

    it("falls back to the saved copy, then to the published defaults, when the content API fails", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                // Each read builds the service afresh, so it holds no newest content of its own.
                const read = Effect.gen(function* () {
                    const api = yield* PortfolioApi;

                    return yield* api.content;
                }).pipe(
                    Effect.provide(
                        PortfolioApi.layer.pipe(
                            Layer.provide([
                                idleFeed,
                                scriptedHttp(() => Effect.succeed(unavailable())),
                            ]),
                        ),
                    ),
                );

                stubStorage([[SAVED_CONTENT_KEY, JSON.stringify(contentAt(4))]]);
                expect(yield* read).toEqual({ content: contentAt(4), freshness: "saved" });

                stubStorage([[SAVED_CONTENT_KEY, "{ corrupt"]]);
                expect(yield* read).toEqual({
                    content: DEFAULT_SITE_CONTENT,
                    freshness: "offline",
                });
            }),
        ));

    it("keeps the newest content when a later read lags behind it", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                stubStorage([]);
                const answers = yield* Ref.make([contentAt(5), contentAt(3)]);

                const http = scriptedHttp(() =>
                    Ref.modify(answers, ([next = contentAt(0), ...rest]) => [
                        Response.json(next),
                        rest,
                    ]),
                );

                yield* Effect.gen(function* () {
                    const api = yield* PortfolioApi;

                    expect(yield* api.content).toEqual({
                        content: contentAt(5),
                        freshness: "live",
                    });
                    expect(yield* api.content).toEqual({
                        content: contentAt(5),
                        freshness: "live",
                    });
                }).pipe(Effect.provide(PortfolioApi.layer.pipe(Layer.provide([idleFeed, http]))));
            }),
        ));
});
