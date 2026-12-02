import { ChallengeGeneration, TurnstileSiteKey } from "#domain/Challenge";
import { VisitorNote } from "@artisann-port/portfolio-domain/content";
import { NoteSubmission } from "@artisann-port/presence/notes";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlServer } from "@effect/ui/html";
import { HtmlLocator, HtmlPlay, TestMediaQueries } from "@effect/ui/html/testing";
import { Locator, Story, TestHost } from "@effect/ui/testing";
import { Deferred, Effect, Layer, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { requestJson, scriptedHttp, unavailable } from "./scripted-http.ts";
import {
    Notes,
    NotesMessage,
    PresentComposer,
    RenderChallenge,
} from "../src/notes/components/Notes.ts";
import {
    NotesProvider,
    NotesProviderMessage,
    NotesProviderProps,
    SubmitNote,
} from "../src/notes/components/NotesProvider.ts";

/** What the challenge mount reports once Turnstile solves `generation`'s challenge. */
const solved = (generation: number, token: string) =>
    NotesMessage.ReceivedToken({ generation: ChallengeGeneration.make(generation), token });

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
    siteKey: TurnstileSiteKey.make("site-key"),
    composerEnabled: true,
});

const memoryStorage = (stored: Readonly<Record<string, string>> = {}) => {
    const values = new Map(Object.entries(stored));

    return {
        values,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
    };
};

const withPending = { [LOCAL_NOTES_KEY]: JSON.stringify([pending]) };

type Outcome = "fail" | "accept";

/** The notes API: each submission is recorded, then answered once `answer` settles. */
const notesApi = (
    submitted: Array<NoteSubmission>,
    answer: (submission: NoteSubmission) => Effect.Effect<Response>,
) =>
    scriptedHttp((request) =>
        request.url === "/api/notes"
            ? Effect.flatMap(requestJson(NoteSubmission, request), (submission) => {
                  submitted.push(submission);

                  return answer(submission);
              })
            : Effect.die(`${request.url} is not part of the notes tests`),
    );

const accepted = (submission: NoteSubmission) =>
    Response.json({ status: "pending", id: submission.id });

const fakeHttp = (outcomes: Array<Outcome>, submitted: Array<NoteSubmission>) =>
    notesApi(submitted, (submission) =>
        Effect.sync(() => (outcomes.shift() === "accept" ? accepted(submission) : unavailable())),
    );

/** Answers every submission once `gate` is opened, so a submission can be held in flight. */
const gatedHttp = (gate: Deferred.Deferred<void>, submitted: Array<NoteSubmission>) =>
    notesApi(submitted, (submission) => Effect.as(Deferred.await(gate), accepted(submission)));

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

const RaceMessage = UiSchema.TaggedEnum({
    ClickedApproveAndStep: {},
    ClickedApproveAndMeasure: {},
    ClickedMeasureFirstNote: {},
    CompletedSignalApproved: { reach: Schema.Literals(["step", "measure"]) },
});

const RaceEvents = UiSchema.TaggedEnum({ Approved: {} });

const SignalApproved = Command.make(
    "SignalApproved",
    { args: { reach: Schema.Literals(["step", "measure"]) } },
    ({ reach }) => Effect.succeed(RaceMessage.CompletedSignalApproved({ reach })),
);

/**
 * Reaches the provider from inside it. Approving changes the page's content first, then reaches
 * the provider with the new props before its notes Subscription has delivered them.
 */
const Approver = Html.component({
    name: "Approver",
    model: Schema.Null,
    message: RaceMessage,
    events: RaceEvents,
}).make({
    init: () => null,
    update: ($, message) =>
        RaceMessage.match(message, {
            ClickedApproveAndStep: () =>
                $.emit(RaceEvents.Approved()).run(SignalApproved.make({ reach: "step" })),
            ClickedApproveAndMeasure: () =>
                $.emit(RaceEvents.Approved()).run(SignalApproved.make({ reach: "measure" })),
            ClickedMeasureFirstNote: () =>
                $.send(
                    NotesProvider,
                    NotesProviderMessage.MeasuredNote({
                        placement: "desktop",
                        id: "note-a",
                        height: 40,
                    }),
                ),
            CompletedSignalApproved: ({ reach }) =>
                $.send(
                    NotesProvider,
                    reach === "step"
                        ? NotesProviderMessage.ClickedNext()
                        : NotesProviderMessage.MeasuredNote({
                              placement: "desktop",
                              id: "local-1",
                              height: 40,
                          }),
                ),
        }),
    view: (h) =>
        h.div(
            h.button.on("click", RaceMessage.ClickedApproveAndStep()).children("Approve and step"),
            h.button
                .on("click", RaceMessage.ClickedApproveAndMeasure())
                .children("Approve and measure"),
            h.button
                .on("click", RaceMessage.ClickedMeasureFirstNote())
                .children("Measure the server-rendered note"),
        ),
});

const RacePageMessage = UiSchema.TaggedEnum({ ApprovedPendingNote: {} });

const RacePage = Html.component({
    name: "RacePage",
    props: NotesProviderProps,
    model: Schema.Array(VisitorNote),
    message: RacePageMessage,
}).make({
    init: ($) => $.props.notes,
    update: {
        ApprovedPendingNote: () => [
            noteA,
            { ...approved("local-1", "My pending note"), name: "Me" },
        ],
    },
    view: (h, notes) =>
        NotesProvider(h, {
            props: { ...h.props, notes },
            view: () =>
                h.main(
                    Notes(h, { key: "desktop", props: { placement: "desktop" } }),
                    Approver(h, {
                        onEmit: { Approved: () => RacePageMessage.ApprovedPendingNote() },
                    }),
                ),
        }),
});

const host = TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()));

const withSubmit = SubmitNote.layer.pipe(Layer.provide(fakeHttp([], [])));

const placementOf = (placement: "desktop" | "mobile") =>
    Locator.attr("aria-labelledby", `portfolio-notes-${placement}-heading`);

const inPlacement = (placement: "desktop" | "mobile", text: string) =>
    Locator.inside(placementOf(placement), Locator.text(text, { exact: true }));

const trigger = (placement: "desktop" | "mobile") =>
    Locator.attr("id", `portfolio-note-trigger-${placement}`);

const dialog = Locator.attr("id", "portfolio-note-composer");

const challenge = Locator.attr("class", "flex justify-center");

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
        const storage = memoryStorage(withPending);
        vi.stubGlobal("localStorage", storage);

        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), props([]));

                yield* Effect.forEach(
                    ["desktop", "mobile"] as const,
                    (placement) =>
                        Effect.gen(function* () {
                            yield* play.expect(inPlacement(placement, "My pending note")).toExist();
                            yield* play.expect(inPlacement(placement, "— Me")).toExist();
                        }),
                    { discard: true },
                );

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
        const storage = memoryStorage({ [LOCAL_NOTES_KEY]: "{not json" });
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

    it.each([
        ["a click", "Approve and step", "First approved note"],
        ["a measurement", "Approve and measure", "My pending note"],
    ] as const)(
        "forgets an approved pending note in storage when %s beats the content update",
        (_label, button, shown) => {
            const storage = memoryStorage(withPending);
            vi.stubGlobal("localStorage", storage);

            return Effect.runPromise(
                Effect.gen(function* () {
                    const play = yield* HtmlPlay.make(
                        RacePage.pipe(Component.provide(withSubmit)),
                        props([]),
                    );

                    yield* play.expect(inPlacement("desktop", "My pending note")).toExist();
                    expect(JSON.parse(storage.values.get(LOCAL_NOTES_KEY) ?? "")).toHaveLength(1);
                    yield* play.click(button);
                    yield* play.expect(inPlacement("desktop", shown)).toExist();
                    expect(storage.values.get(LOCAL_NOTES_KEY)).toBe("[]");
                }).pipe(Effect.scoped, Effect.provide(host)),
            );
        },
    );

    it("leaves the selection to the load when a measurement arrives before local notes load", () => {
        vi.stubGlobal("localStorage", memoryStorage(withPending));

        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(
                    RacePage.pipe(Component.provide(withSubmit)),
                    props([noteA]),
                );

                yield* play.click("Measure the server-rendered note");
                // A browser card measures itself as it mounts, which can be before the load. Replay
                // the provider with the measurement moved ahead of the load: the replay recomputes
                // that step, then stops where it no longer matches the recorded run.
                const path = "/RacePage/NotesProvider[]";
                const log = play.root.log();

                const updateOf = (tag: string) =>
                    log.findIndex(
                        (entry) =>
                            Predicate.isTagged(entry, "Update") &&
                            entry.path === path &&
                            Schema.is(NotesProviderMessage)(entry.message) &&
                            Predicate.isTagged(entry.message, tag),
                    );

                const load = updateOf("CompletedLoadNotes");
                const measure = updateOf("MeasuredNote");
                expect(load).toBeLessThan(measure);

                const reordered = log.flatMap((entry, index) =>
                    index === load
                        ? [log[measure] ?? entry, entry]
                        : index === measure
                          ? []
                          : [entry],
                );

                const replay = Story.fromLog(NotesProvider, reordered, { path });
                expect(replay.divergence?.message).toEqual(
                    NotesProviderMessage.MeasuredNote({
                        placement: "desktop",
                        id: "note-a",
                        height: 40,
                    }),
                );
                // The height is kept, and no selection is pinned before the shuffled order arrives.
                expect(replay.divergence?.recomputed.model).toMatchObject({
                    localLoaded: false,
                    selectedId: null,
                    order: ["note-a"],
                    heights: { desktop: 40 },
                });
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("opens the composer in the clicked placement and closes it from its close button and Escape", () => {
        vi.stubGlobal("localStorage", memoryStorage());

        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), props([noteA]));
                yield* play.expect(dialog).toBeAbsent();
                yield* play.click(trigger("mobile"));
                yield* play.expect(dialog).toHaveCount(1);
                yield* play.expectMount(PresentComposer({ placement: "mobile", handover: null }));
                yield* play.expect(trigger("mobile")).toHaveAttribute("aria-expanded", "true");
                yield* play.expect(trigger("desktop")).toHaveAttribute("aria-expanded", "false");
                yield* play.click(Locator.attr("aria-label", "Close note dialog"));
                yield* play.expect(dialog).toBeAbsent();
                yield* play.expect(trigger("mobile")).toHaveAttribute("aria-expanded", "false");
                yield* play.click(trigger("desktop"));
                yield* play.expect(trigger("desktop")).toHaveAttribute("aria-expanded", "true");
                yield* play.expectMount(PresentComposer({ placement: "desktop", handover: null }));
                yield* play.fire(dialog, "cancel", { cancelable: true });
                yield* play.expect(dialog).toBeAbsent();
                yield* play.expect(trigger("desktop")).toHaveAttribute("aria-expanded", "false");
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("moves an open composer to the visible placement with its draft, focus and caret", () => {
        vi.stubGlobal("localStorage", memoryStorage());

        return Effect.runPromise(
            Effect.gen(function* () {
                const body = HtmlLocator.label("Your note");
                const play = yield* HtmlPlay.make(pageWith(), props([noteA]));
                yield* play.click(trigger("mobile"));
                yield* play.type(body, "Half written");
                yield* play.fire(body, "focus", { focusVisible: true });
                yield* play.fire(body, "selectionchange", { selectionStart: 4, selectionEnd: 9 });
                // The name field's selection event, queued before focus moved, arrives late.
                yield* play.fire(HtmlLocator.label("Name (optional)"), "selectionchange", {
                    selectionStart: 0,
                    selectionEnd: 0,
                });
                yield* play.expectMount(PresentComposer({ placement: "mobile", handover: null }));

                yield* TestMediaQueries.set("(min-width: 64rem)", true);
                yield* play.expectMount(
                    PresentComposer({
                        placement: "desktop",
                        handover: { field: "body", start: 4, end: 9 },
                    }),
                );
                yield* play.expect(trigger("desktop")).toHaveAttribute("aria-expanded", "true");
                yield* play.expect(trigger("mobile")).toHaveAttribute("aria-expanded", "false");
                yield* play.expect(body).toHaveValue("Half written");

                // A composer opened afresh starts without a field to restore.
                yield* play.click(Locator.attr("aria-label", "Close note dialog"));
                yield* play.click(trigger("desktop"));
                yield* play.expectMount(PresentComposer({ placement: "desktop", handover: null }));
            }).pipe(Effect.scoped, Effect.provide(Layer.merge(host, TestMediaQueries.layer))),
        );
    });

    it("ignores a token from a stale challenge and asks for verification first", () => {
        vi.stubGlobal("localStorage", memoryStorage());
        const submitted: Array<NoteSubmission> = [];

        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(["accept"], submitted), props([]));
                yield* play.click(trigger("desktop"));
                yield* play.type(HtmlLocator.label("Your note"), "Hello there");
                yield* play.mounted(challenge, RenderChallenge, solved(0, "stale"));
                yield* play.expect(post).toHaveAttribute("disabled");
                yield* play.submit(HtmlLocator.label("Your note"));
                yield* play
                    .expect(status)
                    .toHaveText("Finish the verification first, then send your note.");
                expect(submitted).toEqual([]);

                yield* play.mounted(challenge, RenderChallenge, solved(1, "fresh"));
                yield* play.expect(post).toHaveAttribute("disabled", false);
                yield* play.click(post);
                expect(submitted.map((submission) => submission.turnstileToken)).toEqual(["fresh"]);
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("retries a failed note with the same id, then shows and keeps the sent note", () => {
        const storage = memoryStorage();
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
                yield* play.mounted(challenge, RenderChallenge, solved(1, "t1"));
                yield* play.click(post);
                yield* play
                    .expect(status)
                    .toHaveText("Sending failed. Your note is still here — please try again.");
                yield* play.expect(HtmlLocator.label("Your note")).toHaveCount(1);

                yield* play.mounted(challenge, RenderChallenge, solved(2, "t2"));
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
        vi.stubGlobal("localStorage", memoryStorage());
        const submitted: Array<NoteSubmission> = [];

        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(["fail", "fail"], submitted), props([]));
                yield* play.click(trigger("desktop"));
                yield* play.type(HtmlLocator.label("Your note"), "Hello there");
                yield* play.mounted(challenge, RenderChallenge, solved(1, "t1"));
                yield* play.click(post);
                yield* play.type(HtmlLocator.label("Your note"), "Hello again");
                yield* play.mounted(challenge, RenderChallenge, solved(2, "t2"));
                yield* play.click(post);
                const [first, edited] = submitted;
                expect(edited?.body).toBe("Hello again");
                expect(edited?.id).not.toBe(first?.id);
            }).pipe(Effect.scoped, Effect.provide(host)),
        );
    });

    it("sends one request for a note in flight, however the composer is reopened or moved", () => {
        const storage = memoryStorage();
        vi.stubGlobal("localStorage", storage);
        const submitted: Array<NoteSubmission> = [];

        return Effect.runPromise(
            Effect.gen(function* () {
                const gate = yield* Deferred.make<void>();

                const page = Page.pipe(
                    Component.provide(
                        SubmitNote.layer.pipe(Layer.provide(gatedHttp(gate, submitted))),
                    ),
                );

                yield* TestMediaQueries.set("(min-width: 64rem)", true);
                const play = yield* HtmlPlay.make(page, props([]));
                const body = HtmlLocator.label("Your note");
                yield* play.click(trigger("desktop"));
                yield* play.type(body, "Hello there");
                yield* play.mounted(challenge, RenderChallenge, solved(1, "t1"));
                yield* play.click(post);
                yield* play.expect(post).toHaveText("Sending…");
                yield* play.submit(body);

                yield* play.click(Locator.attr("aria-label", "Close note dialog"));
                yield* play.click(trigger("desktop"));
                yield* play.expect(post).toHaveText("Sending…");
                yield* play.mounted(challenge, RenderChallenge, solved(3, "t2"));
                yield* play.submit(body);

                yield* TestMediaQueries.set("(min-width: 64rem)", false);
                yield* play.expectMount(PresentComposer({ placement: "mobile", handover: null }));
                yield* play.mounted(challenge, RenderChallenge, solved(4, "t3"));
                yield* play.submit(body);
                expect(submitted).toHaveLength(1);
                expect(storage.values.get(LOCAL_NOTES_KEY)).toBe("[]");

                yield* Deferred.succeed(gate, undefined);
                yield* play
                    .expect(status)
                    .toHaveText(
                        "Shown here and sent for review. It will be public after approval.",
                    );
                expect(submitted).toHaveLength(1);
                expect(JSON.parse(storage.values.get(LOCAL_NOTES_KEY) ?? "[]")).toMatchObject([
                    { id: submitted[0]?.id, body: "Hello there" },
                ]);
                yield* play.submit(body);
                expect(submitted).toHaveLength(1);
            }).pipe(Effect.scoped, Effect.provide(Layer.merge(host, TestMediaQueries.layer))),
        );
    });

    it("explains that posting is unavailable and renders no challenge when disabled", () => {
        vi.stubGlobal("localStorage", memoryStorage());

        return Effect.runPromise(
            Effect.gen(function* () {
                const play = yield* HtmlPlay.make(pageWith(), {
                    notes: [noteA],
                    siteKey: TurnstileSiteKey.make(""),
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

    it("server-renders the first approved note without touching storage or opening the composer", async () => {
        const calls = { getItem: 0, setItem: 0, removeItem: 0 };
        vi.stubGlobal("localStorage", {
            getItem: () => {
                calls.getItem += 1;

                return null;
            },
            setItem: () => {
                calls.setItem += 1;
            },
            removeItem: () => {
                calls.removeItem += 1;
            },
        });

        const rendered = await Effect.runPromise(
            HtmlServer.renderToHtml(pageWith(), props([noteA, noteB])),
        );

        expect(calls).toEqual({ getItem: 0, setItem: 0, removeItem: 0 });
        expect(rendered.failures).toEqual([]);
        expect(rendered.html.match(/First approved note/gu)).toHaveLength(2);
        expect(rendered.html).not.toContain("Second approved note");
        expect(rendered.html).not.toContain("<dialog");
        expect(rendered.html.match(/aria-expanded="false"/gu)).toHaveLength(2);
    });
});
