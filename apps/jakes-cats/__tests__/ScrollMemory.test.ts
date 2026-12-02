import { Router } from "@effect/ui";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AppRoute } from "../src/routes.ts";
import { ScrollMemory } from "../src/scroll/services/ScrollMemory.ts";

class FakeNavigationTiming implements PerformanceEntry {
    readonly name = "document";
    readonly entryType = "navigation";
    readonly startTime = 0;
    readonly duration = 0;
    constructor(readonly type: string) {}
    toJSON() {
        return { type: this.type };
    }
}

/**
 * The browser globals `ScrollMemory` reads, over `storage`, which outlives a reload, and `entry`,
 * the history entry the document shows. `scrollTo` fires the scroll listener, as the browser does.
 */
const browser = (
    storage: Map<string, string>,
    navigationType: string,
    entry: HistoryEntry = { state: {} },
) => {
    let listener = Option.none<() => void>();
    const listening = Deferred.makeUnsafe<void>();

    const window = {
        scrollY: 0,
        scrollTo: ({ top }: { readonly top: number }) => {
            window.scrollY = top;
        },
        addEventListener: (_type: string, handler: () => void) => {
            listener = Option.some(handler);
            Deferred.doneUnsafe(listening, Effect.void);
        },
        removeEventListener: () => {
            listener = Option.none();
        },
    };

    vi.stubGlobal("window", window);
    vi.stubGlobal("history", {
        scrollRestoration: "auto",
        get state() {
            return entry.state;
        },
        replaceState: (state: HistoryEntry["state"]) => {
            entry.state = state;
        },
    });
    vi.stubGlobal("sessionStorage", {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
            storage.set(key, value);
        },
    });
    vi.stubGlobal("requestAnimationFrame", (frame: () => void) => {
        frame();

        return 0;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal("PerformanceNavigationTiming", FakeNavigationTiming);
    vi.spyOn(performance, "getEntriesByType").mockImplementation(() => [
        new FakeNavigationTiming(navigationType),
    ]);

    return {
        listening: Deferred.await(listening),
        scrollBy: (top: number) => {
            window.scrollY = top;
            Option.map(listener, (handler) => handler());
        },
        top: () => window.scrollY,
    };
};

const run = <A, E>(
    url: string,
    body: Effect.Effect<A, E, ScrollMemory | Router.Router | Scope.Scope>,
) =>
    Effect.runPromise(
        body.pipe(
            Effect.scoped,
            Effect.provide(
                ScrollMemory.layer.pipe(
                    Layer.provideMerge(Router.memory({ routes: AppRoute, url })),
                ),
            ),
        ),
    );

/** Runs the scroll tracking for the scope, once the page listens. */
const tracked = (listening: Effect.Effect<void>) =>
    Effect.gen(function* () {
        const memory = yield* ScrollMemory;
        yield* Effect.forkScoped(Stream.runDrain(memory.track));
        yield* listening;

        return memory;
    });

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe("scroll memory", () => {
    it("starts a page pushed after Back at the top, not at the old entry's position", async () => {
        const page = browser(new Map(), "navigate");
        await run(
            "/",
            Effect.gen(function* () {
                const memory = yield* tracked(page.listening);
                const router = yield* Router.Router;
                yield* router.navigate("/photos/123456789012345678");
                yield* memory.restore("Top");
                page.scrollBy(500);
                yield* router.back;
                yield* memory.restore("Saved");
                // Photo B reuses photo A's history index and is never scrolled.
                yield* router.navigate("/photos/223456789012345678");
                yield* memory.restore("Top");
                yield* router.navigate("/top");
                yield* memory.restore("Top");
                yield* router.back;
                yield* memory.restore("Saved");
                expect(router.location().url).toBe("/photos/223456789012345678");
                expect(page.top()).toBe(0);
                page.scrollBy(120);
                yield* router.back;
                yield* router.forward;
                yield* memory.restore("Saved");
                expect(page.top()).toBe(120);
            }),
        );
    });

    it("returns to a pushed entry's top after leaving it before its page loaded", async () => {
        const page = browser(new Map(), "navigate");
        await run(
            "/",
            Effect.gen(function* () {
                const memory = yield* tracked(page.listening);
                const router = yield* Router.Router;
                yield* router.navigate("/photos/123456789012345678");
                yield* memory.enter;
                yield* memory.restore("Top");
                page.scrollBy(500);
                yield* router.back;
                yield* memory.restore("Saved");
                // Photo B reuses photo A's history index, and the user leaves before it loads.
                yield* router.navigate("/photos/223456789012345678");
                yield* memory.enter;
                yield* router.back;
                yield* memory.restore("Saved");
                yield* router.forward;
                yield* memory.restore("Saved");
                expect(router.location().url).toBe("/photos/223456789012345678");
                expect(page.top()).toBe(0);
            }),
        );
    });

    it("doesn't restore another document's position after a reload", async () => {
        const storage = new Map<string, string>();
        const previous = browser(storage, "navigate");
        await run(
            "/top",
            Effect.gen(function* () {
                yield* tracked(previous.listening);
                previous.scrollBy(700);
            }),
        );
        // A new document in the same tab starts at the same Router index, on a new entry.
        const shown: HistoryEntry = { state: {} };
        const fresh = browser(storage, "navigate", shown);
        await run(
            "/",
            Effect.gen(function* () {
                const memory = yield* tracked(fresh.listening);
                yield* memory.restore("Initial");
                expect(fresh.top()).toBe(0);
            }),
        );
        // A reload loads the document again on the same entry.
        const reloaded = browser(storage, "reload", shown);
        await run(
            "/",
            Effect.gen(function* () {
                const memory = yield* tracked(reloaded.listening);
                yield* memory.restore("Initial");
                expect(reloaded.top()).toBe(0);
                reloaded.scrollBy(300);
            }),
        );
        const again = browser(storage, "reload", shown);
        await run(
            "/",
            Effect.gen(function* () {
                const memory = yield* tracked(again.listening);
                yield* memory.restore("Initial");
                expect(again.top()).toBe(300);
            }),
        );
    });

    it("returns to a document's position after a newer document in the tab used its index", async () => {
        const storage = new Map<string, string>();
        const first: Array<Entry> = [];
        const second: Array<Entry> = [];
        const before = browser(storage, "navigate");

        await run(
            "/top",
            Effect.gen(function* () {
                yield* withEntries(first, "first");
                yield* tracked(before.listening);
                before.scrollBy(700);
            }),
        );
        // A full navigation opens a new document, which starts at the same Router index.
        const newer = browser(storage, "navigate");

        await run(
            "/photos/123456789012345678",
            Effect.gen(function* () {
                yield* withEntries(second, "second");
                const memory = yield* tracked(newer.listening);
                yield* memory.restore("Initial");
                expect(newer.top()).toBe(0);
                newer.scrollBy(300);
            }),
        );
        // Back, with the first document out of the cache: it loads again on its own entry.
        const back = browser(storage, "back_forward");

        await run(
            "/top",
            Effect.gen(function* () {
                yield* withEntries(first, "first");
                const memory = yield* tracked(back.listening);
                yield* memory.restore("Initial");
                expect(back.top()).toBe(700);
            }),
        );
    });

    it("returns to a document's position after a newer document used its index, without the Navigation API", async () => {
        const storage = new Map<string, string>();
        const first: HistoryEntry = { state: {} };
        const before = browser(storage, "navigate", first);

        await run(
            "/top",
            Effect.gen(function* () {
                const memory = yield* tracked(before.listening);
                yield* memory.restore("Initial");
                before.scrollBy(700);
            }),
        );
        // A full navigation opens a new document on a new entry, which starts at the same index.
        const newer = browser(storage, "navigate");

        await run(
            "/photos/123456789012345678",
            Effect.gen(function* () {
                const memory = yield* tracked(newer.listening);
                yield* memory.restore("Initial");
                expect(newer.top()).toBe(0);
                newer.scrollBy(300);
            }),
        );
        // Back, with the first document out of the cache: it loads again on its own entry.
        const back = browser(storage, "back_forward", first);

        await run(
            "/top",
            Effect.gen(function* () {
                const memory = yield* tracked(back.listening);
                yield* memory.restore("Initial");
                expect(back.top()).toBe(700);
            }),
        );
    });
});

interface HistoryEntry {
    state: Readonly<Record<string, string>>;
}

interface Entry {
    readonly url: string;
    readonly key: string;
}

/**
 * The Navigation API over the Router's entries in one document: an entry keeps its key across
 * Back and Forward, and a push over it gets a new one.
 */
const withEntries = (entries: Array<Entry>, document: string) =>
    Effect.map(Router.Router, (router) => {
        vi.stubGlobal("navigation", {
            get currentEntry() {
                const { index, url } = router.location();
                const existing = entries[index];

                if (existing !== undefined && existing.url === url) return existing;

                const entry = { url, key: `${document}-${index}-${url}` };

                entries[index] = entry;

                return entry;
            },
        });
    });
