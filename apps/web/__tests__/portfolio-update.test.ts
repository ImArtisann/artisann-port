import { DEFAULT_SITE_CONTENT, type SiteContent } from "@artisann-port/portfolio-domain/content";
import { Subscription } from "@effect/ui";
import { Story } from "@effect/ui/testing";
import { Effect, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { projectImageSource } from "../src/lib/project-image.ts";
import {
    ApplyTheme,
    PortfolioNoDeps,
    ReadTheme,
    WaitBeforeReconnect,
} from "../src/app/portfolio.ts";
import { PortfolioMessage, type PortfolioProps, type Theme } from "../src/app/portfolio-state.ts";

const content = (updatedAt: string | null, bench: number): SiteContent => ({
    ...DEFAULT_SITE_CONTENT,
    updatedAt,
    records: { ...DEFAULT_SITE_CONTENT.records, bench },
});

const props = (initialContent: SiteContent): PortfolioProps => ({
    initialContent,
    initialYear: 2026,
    siteKey: "",
    composerEnabled: false,
});

/** A story past `init`, with the stored theme adopted and the live queries still loading. */
const start = (initialContent: SiteContent, stored: Theme = "dark") =>
    Effect.map(Story.make(PortfolioNoDeps, props(initialContent)), (s) =>
        s
            .keepPending("github")
            .keepPending("weather")
            .keepPending("presence")
            .expectExact(ReadTheme.make({}))
            .resolve(ReadTheme, PortfolioMessage.CompletedReadTheme({ theme: stored })),
    );

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(Effect.scoped(effect));

const CONTENT = Subscription.keyOf("content");
const PUBLISHED = Subscription.keyOf("published");

describe("portfolio content", () => {
    it("keeps newer HTTP content when the watch delivers an older snapshot", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(content("2026-11-10T00:00:00.000Z", 315));
                const newer = content("2026-11-12T04:00:00.000Z", 335);
                s.subscription(CONTENT, PortfolioMessage.ReceivedContent({ content: newer }));
                s.subscription(
                    PUBLISHED,
                    PortfolioMessage.ReceivedPublished({
                        content: content("2026-11-11T00:00:00.000Z", 325),
                        revision: 1,
                    }),
                );
                expect(s.model.content).toEqual(newer);
                expect(s.model.revision).toBe(-1);
            }),
        ));

    it("ignores an older watch revision and content without a timestamp once one is shown", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(content(null, 300));
                const second = content("2026-11-12T00:00:00.000Z", 320);
                s.subscription(
                    PUBLISHED,
                    PortfolioMessage.ReceivedPublished({ content: second, revision: 2 }),
                );
                expect(s.model).toMatchObject({ content: second, revision: 2 });
                // An older revision never wins, even with a later timestamp.
                s.subscription(
                    PUBLISHED,
                    PortfolioMessage.ReceivedPublished({
                        content: content("2026-11-13T00:00:00.000Z", 330),
                        revision: 1,
                    }),
                );
                s.subscription(
                    CONTENT,
                    PortfolioMessage.ReceivedContent({ content: content(null, 340) }),
                );
                expect(s.model.content).toEqual(second);
                // An equal timestamp is the authority's latest word, and it applies.
                const same = content("2026-11-12T00:00:00.000Z", 345);
                s.subscription(CONTENT, PortfolioMessage.ReceivedContent({ content: same }));
                expect(s.model.content).toEqual(same);
            }),
        ));

    it("drops the watch when it fails and opens it again 5 seconds later", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(DEFAULT_SITE_CONTENT);
                expect(s.subscriptions).toEqual(expect.arrayContaining([CONTENT, PUBLISHED]));
                s.subscription(PUBLISHED, PortfolioMessage.FailedWatch()).expectExact(
                    WaitBeforeReconnect.make({}),
                );
                expect(s.model.watchEnabled).toBe(false);
                expect(s.subscriptions).toEqual([CONTENT]);
                s.resolve(WaitBeforeReconnect, PortfolioMessage.CompletedWaitBeforeReconnect());
                expect(s.subscriptions).toEqual(expect.arrayContaining([CONTENT, PUBLISHED]));
            }),
        ));

    it("waits 5 seconds before it reconnects", () =>
        Effect.runPromise(
            Effect.gen(function* () {
                const waiting = yield* Effect.forkChild(
                    WaitBeforeReconnect.make({}).effect ?? Effect.die("an Effect Command"),
                );
                yield* TestClock.adjust("4999 millis");
                expect(waiting.pollUnsafe()).toBeUndefined();
                yield* TestClock.adjust("1 millis");
                expect(yield* Fiber.join(waiting)).toEqual(
                    PortfolioMessage.CompletedWaitBeforeReconnect(),
                );
            }).pipe(Effect.provide(TestClock.layer())),
        ));
});

describe("portfolio theme", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("adopts the theme the pre-paint script applied and toggles it", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(DEFAULT_SITE_CONTENT, "light");
                expect(s.model.theme).toBe("light");
                s.send(PortfolioMessage.ClickedThemeToggle()).expectExact(
                    ApplyTheme.make({ theme: "dark" }),
                );
                expect(s.model.theme).toBe("light");
                s.resolve(ApplyTheme, PortfolioMessage.CompletedApplyTheme({ theme: "dark" }));
                expect(s.model.theme).toBe("dark");
                s.send(PortfolioMessage.ClickedThemeToggle()).expectExact(
                    ApplyTheme.make({ theme: "light" }),
                );
                s.resolve(ApplyTheme, PortfolioMessage.CompletedApplyTheme({ theme: "light" }));
            }),
        ));

    it("applies a theme to the document and stores it, and still applies it when storage is blocked", async () => {
        const classes = new Set(["dark"]);
        const meta = new Map<string, string>([["content", "#111214"]]);
        const stored = new Map<string, string>();
        vi.stubGlobal("document", {
            documentElement: {
                classList: {
                    contains: (name: string) => classes.has(name),
                    toggle: (name: string, on: boolean) =>
                        on ? classes.add(name) : classes.delete(name),
                },
            },
            querySelector: (selector: string) =>
                selector === 'meta[name="theme-color"]'
                    ? { setAttribute: (name: string, value: string) => meta.set(name, value) }
                    : null,
        });
        vi.stubGlobal("localStorage", {
            setItem: (key: string, value: string) => stored.set(key, value),
        });
        const apply = (theme: Theme) =>
            Effect.runPromise(ApplyTheme.make({ theme }).effect ?? Effect.die("an Effect Command"));
        const read = () =>
            Effect.runPromise(ReadTheme.make({}).effect ?? Effect.die("an Effect Command"));

        expect(await read()).toEqual(PortfolioMessage.CompletedReadTheme({ theme: "dark" }));
        expect(await apply("light")).toEqual(
            PortfolioMessage.CompletedApplyTheme({ theme: "light" }),
        );
        expect([...classes]).toEqual([]);
        expect(meta.get("content")).toBe("#F5F6F7");
        expect(stored.get("theme")).toBe("light");
        expect(await read()).toEqual(PortfolioMessage.CompletedReadTheme({ theme: "light" }));

        vi.stubGlobal("localStorage", {
            setItem: () => {
                throw new Error("storage is blocked");
            },
        });
        expect(await apply("dark")).toEqual(
            PortfolioMessage.CompletedApplyTheme({ theme: "dark" }),
        );
        expect([...classes]).toEqual(["dark"]);
        expect(meta.get("content")).toBe("#111214");
    });
});

describe("portfolio projects and images", () => {
    it("retries a failed project preview when the carousel returns to it", () =>
        run(
            Effect.gen(function* () {
                const [first, second] = DEFAULT_SITE_CONTENT.openSource;
                if (first === undefined || second === undefined)
                    throw new Error("fixture needs two");
                const src = projectImageSource(first);
                if (src === null) throw new Error("fixture needs a preview image");
                const s = yield* start(DEFAULT_SITE_CONTENT);
                s.send(PortfolioMessage.CompletedAdoptImage({ src, failed: true }));
                expect(s.model.failedImages).toEqual([src]);
                s.send(PortfolioMessage.ClickedNextProject({ kind: "openSource" }));
                expect(s.model).toMatchObject({
                    openSourceId: second.id,
                    openSourceDirection: 1,
                });
                expect(s.model.failedImages).toEqual([src]);
                s.send(PortfolioMessage.ClickedPreviousProject({ kind: "openSource" }));
                expect(s.model).toMatchObject({
                    openSourceId: first.id,
                    openSourceDirection: -1,
                });
                expect(s.model.failedImages).toEqual([]);
                // The other carousel keeps its own selection.
                expect(s.model.appId).toBeNull();
            }),
        ));

    it("wraps around the carousel in both directions", () =>
        run(
            Effect.gen(function* () {
                const projects = DEFAULT_SITE_CONTENT.openSource;
                const last = projects.at(-1);
                if (projects.length < 2 || last === undefined) throw new Error("fixture needs two");
                const s = yield* start(DEFAULT_SITE_CONTENT);
                s.send(PortfolioMessage.ClickedPreviousProject({ kind: "openSource" }));
                expect(s.model.openSourceId).toBe(last.id);
                s.send(PortfolioMessage.ClickedNextProject({ kind: "openSource" }));
                expect(s.model.openSourceId).toBe(projects[0]?.id);
            }),
        ));

    it("records each settled image once, loaded or failed", () =>
        run(
            Effect.gen(function* () {
                const s = yield* start(DEFAULT_SITE_CONTENT);
                s.send(PortfolioMessage.CompletedAdoptImage({ src: "/a.png", failed: false }));
                s.send(PortfolioMessage.CompletedAdoptImage({ src: "/a.png", failed: false }));
                s.send(PortfolioMessage.CompletedAdoptImage({ src: "/b.png", failed: true }));
                s.send(PortfolioMessage.FailedArtwork({ src: "/b.png" }));
                s.send(PortfolioMessage.FailedArtwork({ src: "https://art/c.jpg" }));
                expect(s.model.loadedImages).toEqual(["/a.png"]);
                expect(s.model.failedImages).toEqual(["/b.png", "https://art/c.jpg"]);
            }),
        ));
});
