import type { SiteContent } from "@artisann-port/portfolio-domain/content";
import { Component } from "@effect/ui";
import { HtmlHydrate, HtmlServer } from "@effect/ui/html";
import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Deferred, Effect, Layer, Option, Stream } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PublishedContentFeed } from "../src/content/services/PublishedContentFeed.ts";
import type { PublishedState } from "../src/domain/Content.ts";
import { SubmitNote } from "../src/notes/components/NotesProvider.ts";
import { projectImageSource } from "../src/lib/project-image.ts";
import { PortfolioPage, PortfolioPageNoDeps } from "../src/PortfolioPage.ts";
import { GetSiteContent } from "../src/queries/GetSiteContent.ts";
import { WatchPublishedContent } from "../src/queries/WatchPublishedContent.ts";
import { AdoptImage, ProjectCarouselMessage } from "../src/widgets/components/ProjectCarousel.ts";
import { content, pendingHttp, play, props, stubBrowser } from "./portfolio-fixtures.ts";

/** The page with its backend faked: `read` is the content API, `watch` the published watch. */
const testPage = (
    watch: () => Stream.Stream<PublishedState, string>,
    read: Effect.Effect<SiteContent> = Effect.never,
) =>
    PortfolioPageNoDeps.pipe(
        Component.provide(
            Layer.mergeAll(
                GetSiteContent.layer,
                WatchPublishedContent.layer,
                SubmitNote.layer,
            ).pipe(
                Layer.provideMerge(
                    Layer.mergeAll(
                        pendingHttp(read),
                        Layer.succeed(PublishedContentFeed, { watch: Stream.suspend(watch) }),
                    ),
                ),
            ),
        ),
    );

const silent = () => Stream.never;

const withBench = (updatedAt: string, bench: number): SiteContent => ({
    ...content,
    updatedAt,
    records: { ...content.records, bench },
});

const bench = (value: number) => Locator.text(String(value), { exact: true });

const openSource = Locator.attr("data-portfolio-section", "open-source");

afterEach(() => vi.unstubAllGlobals());

describe("PortfolioPage", () => {
    it("toggles the theme from the navigation", async () => {
        const classes = stubBrowser();

        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(testPage(silent), props);

                yield* p.click(HtmlLocator.role("button", { name: "Switch to light theme" }));
                yield* p
                    .expect(HtmlLocator.role("button", { name: "Switch to dark theme" }))
                    .toExist();
                expect([...classes]).toEqual([]);
                yield* p.click(HtmlLocator.role("button", { name: "Switch to dark theme" }));
                yield* p
                    .expect(HtmlLocator.role("button", { name: "Switch to light theme" }))
                    .toExist();
                expect([...classes]).toEqual(["dark"]);
            }),
        );
    });

    it("starts in the browser from the props the server rendered into the page state", async () => {
        const rendered = await Effect.runPromise(
            HtmlServer.renderToHtml(PortfolioPage, props, {
                budget: 0,
                static: true,
                includeProps: true,
            }).pipe(Effect.provide(FetchHttpClient.layer)),
        );

        const decoded = await Effect.runPromise(
            HtmlHydrate.decodeProps(PortfolioPage, rendered.state),
        );

        const classes = stubBrowser();

        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(testPage(silent), decoded);

                yield* p.expect(bench(331)).toExist();
                yield* p.click(HtmlLocator.role("button", { name: "Switch to light theme" }));
                yield* p
                    .expect(HtmlLocator.role("button", { name: "Switch to dark theme" }))
                    .toExist();
                expect([...classes]).toEqual([]);
            }),
        );
    });

    it("shows the rendered content until newer content arrives, and keeps it over an older watch snapshot", async () => {
        stubBrowser();

        await play(
            Effect.gen(function* () {
                const read = yield* Deferred.make<SiteContent>();
                const publish = yield* Deferred.make<PublishedState>();

                const p = yield* HtmlPlay.make(
                    testPage(
                        () =>
                            Stream.fromEffect(Deferred.await(publish)).pipe(
                                Stream.concat(Stream.never),
                            ),
                        Deferred.await(read),
                    ),
                    props,
                );

                yield* p.expect(bench(331)).toExist();
                yield* Deferred.succeed(read, withBench("2026-11-12T04:00:00.000Z", 335));
                yield* p.expect(bench(335)).toExist();
                yield* Deferred.succeed(publish, {
                    content: withBench("2026-11-11T00:00:00.000Z", 325),
                    revision: 1,
                });
                yield* TestHost.settle;
                yield* p.expect(bench(335)).toExist();
                yield* p.expect(bench(325)).toBeAbsent();
            }),
        );
    });

    it("keeps fresh content when a later content poll returns an older document", async () => {
        stubBrowser();

        const responses = [
            withBench("2026-11-12T04:00:00.000Z", 340),
            withBench("2026-11-12T02:00:00.000Z", 333),
        ];

        let reads = 0;

        const read = Effect.suspend(() => {
            const response = responses[Math.min(reads, responses.length - 1)];

            reads += 1;

            return response === undefined ? Effect.never : Effect.succeed(response);
        });

        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(testPage(silent, read), props);

                yield* p.expect(bench(340)).toExist();
                yield* TestClock.adjust("60 seconds");
                yield* TestHost.settle;
                expect(reads).toBe(2);
                yield* p.expect(bench(340)).toExist();
                yield* p.expect(bench(333)).toBeAbsent();
            }),
        );
    });

    it("shows published content and reopens a failed watch after 5 seconds", async () => {
        stubBrowser();
        const opens: Array<number> = [];

        const published: PublishedState = {
            content: withBench("2026-11-12T00:00:00.000Z", 999),
            revision: 1,
        };

        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(
                    testPage(() => {
                        opens.push(opens.length);

                        return opens.length === 1
                            ? Stream.make(published).pipe(Stream.concat(Stream.fail("closed")))
                            : Stream.never;
                    }),
                    props,
                );

                yield* p.expect(bench(999)).toExist();
                expect(opens).toHaveLength(1);
                yield* TestClock.adjust("4999 millis");
                yield* TestHost.settle;
                expect(opens).toHaveLength(1);
                yield* TestClock.adjust("1 millis");
                yield* TestHost.settle;
                expect(opens).toHaveLength(2);
                yield* p.expect(bench(999)).toExist();
            }),
        );
    });

    it("settles a preview again when a published edit changes its image but not its project", async () => {
        stubBrowser();
        const [first, ...rest] = content.openSource;

        if (first === undefined) throw new Error("fixture needs a GitHub project");
        const edited = { ...first, url: "https://github.com/ImArtisann/renamed" };
        const firstSrc = Option.getOrThrow(projectImageSource(first));
        const editedSrc = Option.getOrThrow(projectImageSource(edited));

        const image = Locator.attr("alt", `${first.name} Open Graph preview`);
        const settled = "size-full object-cover transition-opacity duration-200 ease-out";

        await play(
            Effect.gen(function* () {
                const publish = yield* Deferred.make<PublishedState>();

                const p = yield* HtmlPlay.make(
                    testPage(() =>
                        Stream.fromEffect(Deferred.await(publish)).pipe(
                            Stream.concat(Stream.never),
                        ),
                    ),
                    props,
                );

                yield* p.mounted(
                    image,
                    AdoptImage,
                    ProjectCarouselMessage.CompletedAdoptImage({ src: firstSrc, failed: false }),
                );
                yield* p.expect(image).toHaveAttribute("class", settled);

                yield* Deferred.succeed(publish, {
                    content: { ...content, openSource: [edited, ...rest] },
                    revision: 1,
                });
                yield* p.expect(image).toHaveAttribute("src", editedSrc);
                yield* p.expect(image).toHaveAttribute("class", `${settled} opacity-0`);
                yield* p.mounted(
                    image,
                    AdoptImage,
                    ProjectCarouselMessage.CompletedAdoptImage({ src: editedSrc, failed: false }),
                );
                yield* p.expect(image).toHaveAttribute("class", settled);
                yield* p
                    .expect(Locator.inside(openSource, Locator.text("GitHub OG image")))
                    .toBeAbsent();
            }),
        );
    });
});
