import { DEFAULT_SITE_CONTENT, type SiteContent } from "@artisann-port/portfolio-domain/content";
import { Component } from "@effect/ui";
import { HtmlHydrate } from "@effect/ui/html";
import {
    HtmlLocator,
    HtmlPlay,
    TestAnimationFrames,
    TestMediaQueries,
} from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Deferred, Effect, Layer, Stream, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
    GetGithubActivity,
    GetWeather,
    LivePresence,
    PublishedContentFeed,
    type PublishedState,
} from "../src/app/live-data.ts";
import { SubmitNote } from "../src/app/notes.ts";
import { Portfolio, PortfolioNoDeps } from "../src/app/portfolio.ts";
import { PortfolioMessage, type PortfolioProps } from "../src/app/portfolio-state.ts";
import { AdoptImage } from "../src/app/widgets.ts";
import { PortfolioHttp } from "../src/lib/api-client.ts";
import { projectImageSource } from "../src/lib/project-image.ts";
import {
    renderDocument,
    renderPortfolio,
    type ClientAssets,
    type DocumentSettings,
} from "../src/ssr.ts";

const content: SiteContent = {
    ...DEFAULT_SITE_CONTENT,
    records: { bench: 331, squat: 487, deadlift: 529 },
    apps: [
        {
            id: "published-app",
            name: "Published app",
            description: "An owner-edited project.",
            url: "https://editor.so",
            ogImageHosts: [],
        },
    ],
    openSource: [
        {
            id: "published-source",
            name: "Published source",
            description: "An owner-edited repository.",
            url: "https://github.com/ImArtisann/published",
        },
        {
            id: "second-source",
            name: "Second source",
            description: "Another owner-edited repository.",
            url: "https://github.com/ImArtisann/second",
        },
    ],
    facts: [{ id: "published-fact", icon: "cats", label: "A published personal fact" }],
    socials: [
        {
            id: "published-social",
            icon: "github",
            label: "Published social",
            url: "https://github.com/ImArtisann",
        },
    ],
    experience: [
        {
            id: "published-job",
            company: "Published company",
            years: "2024 — Present",
            title: "Published role",
        },
    ],
    uses: {
        software: [{ label: "Published editor" }],
        hardware: [{ label: "Published keyboard" }],
        languages: [{ label: "Published language" }],
    },
    notes: [
        {
            id: "published-note",
            name: "A visitor",
            body: "<script>alert('not markup')</script>",
            submittedAt: "2026-09-09T00:00:00.000Z",
            approvedAt: "2026-09-10T00:00:00.000Z",
        },
    ],
    updatedAt: "2026-09-10T00:00:00.000Z",
};
const props: PortfolioProps = {
    initialContent: content,
    initialYear: 2026,
    siteKey: "",
    composerEnabled: false,
};
const assets: ClientAssets = {
    entryScript: "/assets/entry-fixture.js",
    stylesheets: ["/assets/style-fixture.css"],
    modulePreloads: [],
    headScripts: [],
};
const DEFAULT_SETTINGS: DocumentSettings = { traksSiteKey: "", assetsHost: "" };

/** The render the Worker and the prerender run: nothing is waited for. */
const render = () => Effect.runPromise(renderPortfolio(props));

afterEach(() => vi.unstubAllGlobals());

describe("build-rendered Effect UI portfolio", () => {
    it("renders every published section and safe note text without acquiring browser resources", async () => {
        let networkAcquisitions = 0;
        vi.stubGlobal("fetch", () => {
            networkAcquisitions += 1;
            throw new Error("SSR must not fetch");
        });
        vi.stubGlobal(
            "WebSocket",
            class {
                constructor() {
                    networkAcquisitions += 1;
                    throw new Error("SSR must not open sockets");
                }
            },
        );
        const rendered = await render();
        expect(rendered.failures).toEqual([]);
        for (const value of [
            "331",
            "487",
            "529",
            "Published app",
            "Published source",
            "A published personal fact",
            "Published social",
            "Published company",
            "Published role",
            "Published editor",
            "Published keyboard",
            "Published language",
        ])
            expect(rendered.html).toContain(value);
        for (const section of [
            "site-navigation",
            "page-grid",
            "sidebar",
            "domains",
            "deployed-apps",
            "listening-notes",
            "socials",
            "open-source",
            "cat-gallery",
            "git-history",
            "personal-photos",
            "uses",
            "experience-socials",
            "work-experience",
            "status-weather",
            "visitor-notes",
            "bottom-contact",
            "footer",
        ])
            expect(rendered.html).toContain(`data-portfolio-section="${section}"`);
        for (const node of [
            "SGDDb",
            "OYWzR",
            "rN8gr",
            "uUTF6",
            "HBGRh",
            "FIClU",
            "i5zhN",
            "B2q4fP",
            "LWPRy",
            "Y5A1J",
            "I7lMtH",
            "lTwEH",
            "S3g7P",
            "nYszh",
            "P9RRLh",
            "s6ZG2G",
            "usrua",
            "tXZgT",
            "oaer3",
            "d6Lg3",
            "Ea0Rh",
        ])
            expect(rendered.html).toContain(`data-design-node="${node}"`);
        expect(rendered.html).toContain("&lt;script&gt;alert('not markup')&lt;/script&gt;");
        expect(rendered.html).not.toContain("<script>alert('not markup')</script>");
        // Live data shows its loading state; the browser fetches it after hydration.
        for (const loading of [
            "Checking playback",
            "Connecting",
            "Waiting for weather",
            "Awaiting GitHub data",
            "A few moments from my life",
            "Cat photos go here",
        ])
            expect(rendered.html).toContain(loading);
        expect(rendered.state["~query"]).toEqual({});
        expect(networkAcquisitions).toBe(0);
    });

    it("delivers canonical and social metadata, a static Turnstile tag, and stored theme before paint", async () => {
        const document = renderDocument(await render(), assets, DEFAULT_SETTINGS);
        expect(document.startsWith('<!doctype html>\n<html class="dark" lang="en"')).toBe(true);
        expect(document).toMatch(
            /<title[^>]*>Artisann \| Developer &amp; Automation Architect<\/title>/u,
        );
        expect(document).toMatch(
            /<link rel="canonical" href="https:\/\/www\.artisann\.dev\/"[^>]*>/u,
        );
        expect(document).toMatch(
            /<meta property="og:url" content="https:\/\/www\.artisann\.dev\/"[^>]*>/u,
        );
        expect(document).toContain(
            '<meta property="og:title" content="Artisann | Developer &amp; Automation Architect">',
        );
        expect(document).toContain('<meta name="twitter:card" content="summary_large_image">');
        for (const image of ['<meta property="og:image"', '<meta name="twitter:image"'])
            expect(document).toMatch(
                new RegExp(
                    `${image} content="https://assets\\.artisann\\.dev/opengraph/site\\.[0-9a-f]{16}\\.png">`,
                    "u",
                ),
            );
        expect(document).toContain('<meta property="og:image:width" content="1200">');
        expect(document).toContain('<meta name="theme-color" content="#111214">');
        expect(document).toContain('<link rel="icon" href="/favicon.ico" sizes="any">');
        expect(document).toContain(
            '<script defer src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"></script>',
        );
        expect(document).toContain(".portfolio-notes-dialog {");
        expect(document.indexOf('localStorage.getItem("theme")')).toBeLessThan(
            document.indexOf("<body>"),
        );
        expect(document).toContain(
            '<link rel="stylesheet" crossorigin href="/assets/style-fixture.css">',
        );
        expect(document).toContain('<script type="application/json" id="state">');
        expect(document).toContain(
            '<script type="module" crossorigin src="/assets/entry-fixture.js"></script>',
        );
        expect(document).not.toContain("analytics-collect.artisann.dev/t.js");
        expect(document).not.toContain("window.traks");
    });

    it("serves the social image from a configured assets host", async () => {
        const document = renderDocument(await render(), assets, {
            ...DEFAULT_SETTINGS,
            assetsHost: "example.test",
        });
        for (const image of ['<meta property="og:image"', '<meta name="twitter:image"'])
            expect(document).toMatch(
                new RegExp(
                    `${image} content="https://example\\.test/opengraph/site\\.[0-9a-f]{16}\\.png">`,
                    "u",
                ),
            );
        expect(document.slice(0, document.indexOf("</head>"))).not.toContain("assets.artisann.dev");
    });

    it("adds Traks' queue stub and script only for a site key, escaping it", async () => {
        const document = renderDocument(await render(), assets, {
            ...DEFAULT_SETTINGS,
            traksSiteKey: 'key"<&',
        });
        const stub = document.indexOf(
            "<script>window.traks=window.traks||function(){(window.traks.q=window.traks.q||[]).push(arguments)}</script>",
        );
        const script = document.indexOf(
            '<script defer data-site="key&quot;&lt;&amp;" src="https://analytics-collect.artisann.dev/t.js"></script>',
        );
        expect(stub).toBeGreaterThan(-1);
        expect(script).toBeGreaterThan(stub);
        expect(script).toBeLessThan(document.indexOf("</head>"));
    });
});

const fakeHttp = Layer.succeed(
    PortfolioHttp,
    PortfolioHttp.of({
        content: Effect.never,
        photos: () => Effect.succeed([]),
        github: Effect.die("github is read through its query"),
        weather: Effect.die("weather is read through its query"),
        submitNote: () => Effect.die("no note is sent here"),
    }),
);

/** The page with every live source faked; `feed` is the PublishedContent watch. */
const testPortfolio = (feed: Layer.Layer<PublishedContentFeed>) =>
    PortfolioNoDeps.pipe(
        Component.provide(
            Layer.mergeAll(
                SubmitNote.toLayer(() => Effect.die("no note is sent here")),
                GetGithubActivity.toLayer(() => Effect.never),
                GetWeather.toLayer(() => Effect.never),
                LivePresence.toLayer(() => Stream.never),
                feed,
            ).pipe(Layer.provideMerge(fakeHttp)),
        ),
    );

const watching = (open: () => Stream.Stream<PublishedState, string>) =>
    Layer.succeed(PublishedContentFeed, { watch: Stream.suspend(open) });

/** The document the theme Commands read and write. */
const stubDocument = () => {
    const classes = new Set(["dark"]);
    vi.stubGlobal("document", {
        documentElement: {
            classList: {
                contains: (name: string) => classes.has(name),
                toggle: (name: string, on: boolean) =>
                    on ? classes.add(name) : classes.delete(name),
            },
        },
        querySelector: () => null,
    });
    return classes;
};

const play = <A, E>(
    effect: Effect.Effect<
        A,
        E,
        | TestHost.TestHost
        | TestMediaQueries.TestMediaQueries
        | TestAnimationFrames.TestAnimationFrames
        | Scope.Scope
    >,
) =>
    Effect.runPromise(
        effect.pipe(
            Effect.scoped,
            Effect.provide(
                Layer.mergeAll(TestMediaQueries.layer, TestAnimationFrames.layer).pipe(
                    Layer.provideMerge(
                        TestHost.layer().pipe(Layer.provideMerge(TestClock.layer())),
                    ),
                ),
            ),
        ),
    );

const openSource = Locator.attr("data-portfolio-section", "open-source");
const button = (name: string) => Locator.inside(openSource, HtmlLocator.role("button", { name }));

describe("the running portfolio", () => {
    it("toggles the theme from the navigation", async () => {
        const classes = stubDocument();
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(testPortfolio(watching(() => Stream.never)), props);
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
        const classes = stubDocument();
        const rendered = await render();
        const decoded = await Effect.runPromise(HtmlHydrate.decodeProps(Portfolio, rendered.state));
        expect(decoded).toEqual(props);
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(
                    testPortfolio(watching(() => Stream.never)),
                    decoded,
                );
                yield* p.expect(Locator.text("331", { exact: true })).toExist();
                yield* p.click(HtmlLocator.role("button", { name: "Switch to light theme" }));
                yield* p
                    .expect(HtmlLocator.role("button", { name: "Switch to dark theme" }))
                    .toExist();
                expect([...classes]).toEqual([]);
            }),
        );
    });

    it("settles a preview again when a published edit changes its image but not its project", async () => {
        stubDocument();
        const [first, ...rest] = content.openSource;
        if (first === undefined) throw new Error("fixture needs a GitHub project");
        const edited = { ...first, url: "https://github.com/ImArtisann/renamed" };
        const firstSrc = projectImageSource(first);
        const editedSrc = projectImageSource(edited);
        if (firstSrc === null || editedSrc === null) throw new Error("fixture needs previews");
        const image = Locator.attr("alt", `${first.name} Open Graph preview`);
        const settled = "size-full object-cover transition-opacity duration-200 ease-out";
        await play(
            Effect.gen(function* () {
                const publish = yield* Deferred.make<PublishedState>();
                const p = yield* HtmlPlay.make(
                    testPortfolio(
                        watching(() =>
                            Stream.fromEffect(Deferred.await(publish)).pipe(
                                Stream.concat(Stream.never),
                            ),
                        ),
                    ),
                    props,
                );
                yield* p.mounted(
                    image,
                    AdoptImage,
                    PortfolioMessage.CompletedAdoptImage({ src: firstSrc, failed: false }),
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
                    PortfolioMessage.CompletedAdoptImage({ src: editedSrc, failed: false }),
                );
                yield* p.expect(image).toHaveAttribute("class", settled);
                yield* p
                    .expect(Locator.inside(openSource, Locator.text("GitHub OG image")))
                    .toBeAbsent();
            }),
        );
    });

    it("settles a preview image and retries a failed one when the carousel returns to it", async () => {
        stubDocument();
        const [first, second] = content.openSource;
        const firstSrc = first === undefined ? null : projectImageSource(first);
        const secondSrc = second === undefined ? null : projectImageSource(second);
        if (first === undefined || second === undefined || firstSrc === null || secondSrc === null)
            throw new Error("fixture needs two GitHub projects");
        const image = (name: string) => Locator.attr("alt", `${name} Open Graph preview`);
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(testPortfolio(watching(() => Stream.never)), props);
                yield* p
                    .expect(image(first.name))
                    .toHaveAttribute(
                        "class",
                        "size-full object-cover transition-opacity duration-200 ease-out opacity-0",
                    );
                yield* p
                    .expect(Locator.inside(openSource, Locator.text("GitHub OG image")))
                    .toExist();
                yield* p.mounted(
                    image(first.name),
                    AdoptImage,
                    PortfolioMessage.CompletedAdoptImage({ src: firstSrc, failed: true }),
                );
                yield* p.expect(image(first.name)).toBeAbsent();
                yield* p
                    .expect(Locator.text(`Preview unavailable · Visit ${first.name}`))
                    .toExist();

                yield* p.click(button("Next project"));
                yield* p.mounted(
                    image(second.name),
                    AdoptImage,
                    PortfolioMessage.CompletedAdoptImage({ src: secondSrc, failed: false }),
                );
                yield* p
                    .expect(image(second.name))
                    .toHaveAttribute(
                        "class",
                        "size-full object-cover transition-opacity duration-200 ease-out",
                    );
                yield* p
                    .expect(Locator.inside(openSource, Locator.text("GitHub OG image")))
                    .toBeAbsent();

                yield* p.click(button("Previous project"));
                yield* p.expect(image(first.name)).toExist();
                yield* p
                    .expect(Locator.text(`Preview unavailable · Visit ${first.name}`))
                    .toBeAbsent();
            }),
        );
    });

    it("shows published content and reopens a failed watch after 5 seconds", async () => {
        stubDocument();
        const opens: Array<number> = [];
        const published: PublishedState = {
            content: { ...content, records: { ...content.records, bench: 999 } },
            revision: 1,
        };
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(
                    testPortfolio(
                        watching(() => {
                            opens.push(opens.length);
                            return opens.length === 1
                                ? Stream.make(published).pipe(Stream.concat(Stream.fail("closed")))
                                : Stream.never;
                        }),
                    ),
                    props,
                );
                yield* p.expect(Locator.text("999", { exact: true })).toExist();
                expect(opens).toHaveLength(1);
                yield* TestClock.adjust("4999 millis");
                yield* TestHost.settle;
                expect(opens).toHaveLength(1);
                yield* TestClock.adjust("1 millis");
                yield* TestHost.settle;
                expect(opens).toHaveLength(2);
                yield* p.expect(Locator.text("999", { exact: true })).toExist();
            }),
        );
    });
});
