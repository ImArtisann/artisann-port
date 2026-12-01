import type { VisitorNote } from "@artisann-port/portfolio-domain/content";
import type { NoteSubmission } from "@artisann-port/presence/notes";
import { Component } from "@effect/ui";
import { Html, HtmlServer } from "@effect/ui/html";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "@effect/ui/html/testing";
import { Locator, TestHost } from "@effect/ui/testing";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
    Notes,
    NotesProvider,
    NotesProviderProps,
    RenderChallenge,
    ShowComposer,
    SubmitNote,
} from "../src/app/notes.ts";
import { ApiError, PortfolioHttp } from "../src/lib/api-client.ts";

const LOCAL_NOTES_KEY = "artisann:visitor-notes";

const approved = (id: string, body: string): VisitorNote => ({
    id,
    name: null,
    body,
    submittedAt: "2026-09-09T00:00:00.000Z",
    approvedAt: "2026-09-10T00:00:00.000Z",
});
const noteA = approved("note-a", "First approved note");
const noteB = approved("note-b", "Second approved note");
const pending = {
    id: "local-1",
    name: "Me",
    body: "My pending note",
    submittedAt: "2026-09-11T00:00:00.000Z",
};

const props = (notes: ReadonlyArray<VisitorNote>): NotesProviderProps => ({
    notes,
    siteKey: "site-key",
    composerEnabled: true,
});

const memoryStorage = (initial: string | null) => {
    const values = new Map<string, string>();
    if (initial !== null) values.set(LOCAL_NOTES_KEY, initial);
    return {
        values,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
    };
};

type Outcome = "fail" | "accept";

const fakeHttp = (outcomes: Array<Outcome>, submitted: Array<NoteSubmission>) =>
    Layer.succeed(PortfolioHttp, {
        content: Effect.die("content is not part of the notes tests"),
        photos: () => Effect.die("photos are not part of the notes tests"),
        github: Effect.die("github is not part of the notes tests"),
        weather: Effect.die("weather is not part of the notes tests"),
        submitNote: (submission) =>
            Effect.suspend(() => {
                submitted.push(submission);
                return outcomes.shift() === "accept"
                    ? Effect.succeed({ status: "pending" as const, id: submission.id })
                    : Effect.fail(new ApiError({ operation: "notes" }));
            }),
    });

/** Stands in for the shell: one provider around both placements. */
const Page = Html.component({
    name: "Page",
    props: NotesProviderProps,
    model: Schema.Null,
    message: Schema.Never,
}).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
        NotesProvider(h, {
            props: h.props,
            view: () =>
                h.main(
                    Notes(h, { key: "desktop", props: { placement: "desktop" } }),
                    Notes(h, { key: "mobile", props: { placement: "mobile" } }),
                ),
        }),
});

const pageWith = (outcomes: Array<Outcome> = [], submitted: Array<NoteSubmission> = []) =>
    Page.pipe(
        Component.provide(SubmitNote.layer.pipe(Layer.provide(fakeHttp(outcomes, submitted)))),
    );

const host = TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()));

const placementOf = (placement: "desktop" | "mobile") =>
    Locator.attr("aria-labelledby", `portfolio-notes-${placement}-heading`);
const inPlacement = (placement: "desktop" | "mobile", text: string) =>
    Locator.inside(placementOf(placement), Locator.text(text, { exact: true }));
const trigger = (placement: "desktop" | "mobile") =>
    Locator.attr("id", `portfolio-note-trigger-${placement}`);
const dialog = Locator.attr("id", "portfolio-note-composer");
const challenge = Locator.attr("class", "flex justify-center");
// The composer's dialog is shown by its mount, which a Play records without running, so role
// queries, which skip closed dialogs, cannot see inside it.
const status = Locator.attr("role", "status");
const post = Locator.attr("type", "submit");
const next = Locator.inside(
    placementOf("desktop"),
    HtmlLocator.role("button", { name: "Next note" }),
);
const previous = Locator.inside(
    placementOf("desktop"),
    HtmlLocator.role("button", { name: "Previous note" }),
);

afterEach(() => vi.unstubAllGlobals());

describe("Notes", () => {
    it("restores pending notes, merges live content into the browse order, and steps through it", () => {
        const storage = memoryStorage(JSON.stringify([pending]));
        vi.stubGlobal("localStorage", storage);
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), props([]));
                for (const placement of ["desktop", "mobile"] as const) {
                    yield* play.expect(inPlacement(placement, "My pending note")).toExist();
                    yield* play.expect(inPlacement(placement, "— Me")).toExist();
                }
                yield* play.expect(next).toHaveAttribute("disabled");

                // The owner approved the pending note and published another one.
                play.root.setProps(
                    props([noteA, { ...approved("local-1", "My pending note"), name: "Me" }]),
                );
                yield* play.expect(inPlacement("desktop", "My pending note")).toExist();
                expect(storage.values.get(LOCAL_NOTES_KEY)).toBe("[]");

                yield* play.click(next);
                yield* play.expect(inPlacement("desktop", "First approved note")).toExist();
                yield* play.expect(inPlacement("mobile", "First approved note")).toExist();
                yield* play.click(next);
                yield* play.expect(inPlacement("desktop", "My pending note")).toExist();
                yield* play.click(previous);
                yield* play.expect(inPlacement("desktop", "First approved note")).toExist();

                // An unpublished note leaves the order; the selection falls back to what remains.
                play.root.setProps(props([noteB]));
                yield* play.expect(inPlacement("desktop", "Second approved note")).toExist();
                yield* play.expect(inPlacement("desktop", "First approved note")).toBeAbsent();
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("treats corrupt storage as no pending notes and rewrites it", () => {
        const storage = memoryStorage("{not json");
        vi.stubGlobal("localStorage", storage);
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), props([]));
                yield* play
                    .expect(
                        Locator.inside(
                            placementOf("desktop"),
                            Locator.text("Be the first to leave one."),
                        ),
                    )
                    .toExist();
                yield* play
                    .expect(Locator.inside(placementOf("desktop"), Locator.tag("br")))
                    .toExist();
                expect(storage.values.get(LOCAL_NOTES_KEY)).toBe("[]");
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("keeps notes working when storage is blocked", () => {
        vi.stubGlobal("localStorage", {
            getItem: () => {
                throw new Error("blocked");
            },
            setItem: () => {
                throw new Error("blocked");
            },
            removeItem: () => {
                throw new Error("blocked");
            },
        });
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), props([noteA]));
                yield* play.expect(inPlacement("desktop", "First approved note")).toExist();
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("opens the composer in the clicked placement and closes it from its close button", () => {
        vi.stubGlobal("localStorage", memoryStorage(null));
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), props([noteA]));
                yield* play.expect(dialog).toBeAbsent();
                yield* play.click(trigger("mobile"));
                yield* play.expect(dialog).toHaveCount(1);
                yield* play.expectMount(ShowComposer({ placement: "mobile" }));
                yield* play.expect(trigger("mobile")).toHaveAttribute("aria-expanded", "true");
                yield* play.expect(trigger("desktop")).toHaveAttribute("aria-expanded", "false");
                yield* play.click(Locator.attr("aria-label", "Close note dialog"));
                yield* play.expect(dialog).toBeAbsent();
                yield* play.expect(trigger("mobile")).toHaveAttribute("aria-expanded", "false");
                yield* play.click(trigger("desktop"));
                yield* play.expect(trigger("desktop")).toHaveAttribute("aria-expanded", "true");
                yield* play.expectMount(ShowComposer({ placement: "desktop" }));
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("moves an open composer, with its draft, to the placement the viewport shows", () => {
        vi.stubGlobal("localStorage", memoryStorage(null));
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), props([noteA]));
                yield* play.click(trigger("mobile"));
                yield* play.type(HtmlLocator.label("Your note"), "Half written");
                yield* play.expectMount(ShowComposer({ placement: "mobile" }));

                yield* TestMediaQueries.set("(min-width: 64rem)", true);
                yield* play.expectMount(ShowComposer({ placement: "desktop" }));
                yield* play.expect(trigger("desktop")).toHaveAttribute("aria-expanded", "true");
                yield* play.expect(trigger("mobile")).toHaveAttribute("aria-expanded", "false");
                yield* play.expect(HtmlLocator.label("Your note")).toHaveValue("Half written");
            }).pipe(Effect.scoped, Effect.provide(Layer.merge(host, TestMediaQueries.layer))),
        );
    });

    it("ignores a token from a stale challenge and asks for verification first", () => {
        vi.stubGlobal("localStorage", memoryStorage(null));
        const submitted: Array<NoteSubmission> = [];
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(["accept"], submitted), props([]));
                yield* play.click(trigger("desktop"));
                yield* play.type(HtmlLocator.label("Your note"), "Hello there");
                yield* play.mounted(challenge, RenderChallenge, { generation: 0, token: "stale" });
                yield* play.expect(post).toHaveAttribute("disabled");
                yield* play.submit(HtmlLocator.label("Your note"));
                yield* play
                    .expect(status)
                    .toHaveText("Finish the verification first, then send your note.");
                expect(submitted).toEqual([]);

                yield* play.mounted(challenge, RenderChallenge, { generation: 1, token: "fresh" });
                yield* play.expect(post).toHaveAttribute("disabled", false);
                yield* play.click(post);
                expect(submitted.map((submission) => submission.turnstileToken)).toEqual(["fresh"]);
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("retries a failed note with the same id, then shows and keeps the sent note", () => {
        const storage = memoryStorage(null);
        vi.stubGlobal("localStorage", storage);
        const submitted: Array<NoteSubmission> = [];
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(
                    pageWith(["fail", "accept"], submitted),
                    props([noteA]),
                );
                yield* play.click(trigger("desktop"));
                yield* play.type(HtmlLocator.label("Name (optional)"), "  Al ");
                yield* play.type(HtmlLocator.label("Your note"), "Hello there");
                yield* play.expect(Locator.text("11 / 120")).toExist();
                yield* play.mounted(challenge, RenderChallenge, { generation: 1, token: "t1" });
                yield* play.click(post);
                yield* play
                    .expect(status)
                    .toHaveText("Sending failed. Your note is still here — please try again.");
                yield* play.expect(HtmlLocator.label("Your note")).toHaveCount(1);

                yield* play.mounted(challenge, RenderChallenge, { generation: 2, token: "t2" });
                yield* play.click(post);
                yield* play
                    .expect(status)
                    .toHaveText(
                        "Shown here and sent for review. It will be public after approval.",
                    );
                yield* play.expect(post).toHaveText("Sent for review.");
                yield* play.expect(post).toHaveAttribute("disabled");

                expect(
                    submitted.map(({ name, body, turnstileToken }) => [name, body, turnstileToken]),
                ).toEqual([
                    ["Al", "Hello there", "t1"],
                    ["Al", "Hello there", "t2"],
                ]);
                const [first, retry] = submitted;
                expect(retry?.id).toBe(first?.id);
                yield* play.expect(inPlacement("mobile", "Hello there")).toExist();
                yield* play.expect(inPlacement("mobile", "— Al")).toExist();
                expect(JSON.parse(storage.values.get(LOCAL_NOTES_KEY) ?? "[]")).toMatchObject([
                    { id: first?.id, name: "Al", body: "Hello there" },
                ]);
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("gives an edited note a new submission id", () => {
        vi.stubGlobal("localStorage", memoryStorage(null));
        const submitted: Array<NoteSubmission> = [];
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(["fail", "fail"], submitted), props([]));
                yield* play.click(trigger("desktop"));
                yield* play.type(HtmlLocator.label("Your note"), "Hello there");
                yield* play.mounted(challenge, RenderChallenge, { generation: 1, token: "t1" });
                yield* play.click(post);
                yield* play.type(HtmlLocator.label("Your note"), "Hello again");
                yield* play.mounted(challenge, RenderChallenge, { generation: 2, token: "t2" });
                yield* play.click(post);
                const [first, edited] = submitted;
                expect(edited?.body).toBe("Hello again");
                expect(edited?.id).not.toBe(first?.id);
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("explains that posting is unavailable and renders no challenge when disabled", () => {
        vi.stubGlobal("localStorage", memoryStorage(null));
        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), {
                    notes: [noteA],
                    siteKey: "",
                    composerEnabled: true,
                });
                yield* play.click(trigger("desktop"));
                yield* play.expect(Locator.text("Posting is not available yet.")).toExist();
                yield* play.expect(challenge).toBeAbsent();
                yield* play.type(HtmlLocator.label("Your note"), "Hello there");
                yield* play.expect(post).toHaveAttribute("disabled");
                yield* play.submit(HtmlLocator.label("Your note"));
                yield* play.expect(status).toHaveText("");
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("server-renders the first approved note without reading storage or opening the composer", async () => {
        vi.stubGlobal("localStorage", {
            getItem: () => {
                throw new Error("server rendering must not read visitor storage");
            },
        });
        const rendered = await Effect.runPromise(
            HtmlServer.renderToHtml(pageWith(), props([noteA, noteB])),
        );
        expect(rendered.failures).toEqual([]);
        expect(rendered.html.match(/First approved note/gu)).toHaveLength(2);
        expect(rendered.html).not.toContain("Second approved note");
        expect(rendered.html).not.toContain("<dialog");
        expect(rendered.html.match(/aria-expanded="false"/gu)).toHaveLength(2);
    });
});
