import { Command, Component, Mount, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Queue from "effect/Queue";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
    EntryId,
    IsoTimestamp,
    normalizeNoteName,
    normalizeNoteText,
} from "@artisann-port/portfolio-domain/content";
import type { VisitorNote } from "@artisann-port/portfolio-domain/content";
import {
    NOTE_BODY_MAX,
    NOTE_NAME_MAX,
    NoteSubmissionId,
    TURNSTILE_ACTION,
    newSubmissionId,
} from "@artisann-port/presence/notes";
import { TurnstileSiteKey } from "#domain/Challenge";
import { NOTES_SETTINGS } from "../lib/notes-settings.ts";
import { GetSiteContent } from "#queries/GetSiteContent";
import { PortfolioApi, RefreshPortfolio, savedCopy } from "./content.ts";
import type { SiteReading } from "./content.ts";
import { sprite } from "./sprites.ts";
import "./cork.css";

declare global {
    interface Window {
        turnstile?: TurnstileApi;
    }
}

interface TurnstileOptions {
    readonly sitekey: string;
    readonly action: string;
    readonly theme: "light";
    readonly size: "flexible" | "compact";
    readonly callback: (token: string) => void;
    readonly "expired-callback": () => void;
    readonly "error-callback": () => void;
}

interface TurnstileApi {
    readonly render: (container: HTMLElement, options: TurnstileOptions) => string;
    readonly remove: (widgetId: string) => void;
}

const turnstileSiteKey: Option.Option<TurnstileSiteKey> = NOTES_SETTINGS.composerEnabled
    ? Option.some(NOTES_SETTINGS.siteKey)
    : Option.none();

const turnstileScript = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** A note this visitor sent, shown on their board until the approved copy with the same id arrives. */
const PendingNote = Schema.Struct({
    id: NoteSubmissionId,
    name: Schema.NullOr(Schema.String),
    body: Schema.String,
    submittedAt: IsoTimestamp,
});

type PendingNote = typeof PendingNote.Type;

const Draft = Schema.Struct({
    id: NoteSubmissionId,
    name: Schema.NullOr(Schema.String),
    body: Schema.String,
});

const Failure = Schema.Literals([
    "invalid",
    "verification",
    "unconfigured",
    "forbidden",
    "throttled",
    "unavailable",
]);

type Failure = typeof Failure.Type;

const CorkModel = Schema.Struct({
    composing: Schema.Boolean,
    reading: Schema.NullOr(EntryId),
    name: Schema.String,
    body: Schema.String,
    token: Schema.String.pipe(Schema.Redacted, Schema.NullOr),
    turnstile: Schema.Literals(["loading", "ready", "unavailable"]),
    attempt: Schema.Int,
    status: Schema.Literals(["idle", "sending", "sent", "failed"]),
    failure: Schema.NullOr(Failure),
    draft: Schema.NullOr(Draft),
    pending: Schema.Array(PendingNote),
});

type CorkModel = typeof CorkModel.Type;

const CorkMessage = UiSchema.TaggedEnum({
    ClickedAddNote: {},
    ClickedCloseComposer: {},
    ClickedNote: { id: EntryId },
    ClickedCloseNote: {},
    ClickedRetry: {},
    PressedEscape: {},
    SteppedToNote: { id: EntryId },
    UpdatedName: { value: Schema.String },
    UpdatedBody: { value: Schema.String },
    SubmittedNote: {},
    ReceivedTurnstileToken: { token: Schema.Redacted(Schema.String) },
    ExpiredTurnstileToken: {},
    FailedTurnstile: {},
    SucceededSubmitNote: { note: PendingNote },
    FailedSubmitNote: { reason: Failure, draft: Draft },
    LoadedPendingNotes: { notes: Schema.Array(PendingNote) },
    ReceivedApprovedNotes: { ids: Schema.Array(EntryId) },
});

type CorkMessage = typeof CorkMessage.Type;

class PendingNotes extends Context.Service<
    PendingNotes,
    {
        readonly load: Effect.Effect<ReadonlyArray<PendingNote>>;
        readonly save: (notes: ReadonlyArray<PendingNote>) => Effect.Effect<void>;
    }
>()("jak-es-personal-site/studio/cork/PendingNotes", {
    make: Effect.sync(() => {
        // Notes sent this visit still show from the Model when storage is blocked.
        const copy = savedCopy("artisann:visitor-notes", Schema.Array(PendingNote));

        return {
            load: copy.read.pipe(
                Effect.map(Option.getOrElse((): ReadonlyArray<PendingNote> => [])),
                Effect.withSpan("PendingNotes.load"),
            ),
            save: Effect.fn("PendingNotes.save")(function* (notes: ReadonlyArray<PendingNote>) {
                yield* copy.write(notes);
            }),
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

class LoadPendingNotes extends Command.Service<LoadPendingNotes>()("cork/LoadPendingNotes", {
    success: CorkMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const store = yield* PendingNotes;

            return () =>
                Effect.map(store.load, (notes) => CorkMessage.LoadedPendingNotes({ notes }));
        }),
    );
}

class SavePendingNotes extends Command.Service<SavePendingNotes>()("cork/SavePendingNotes", {
    args: { notes: Schema.Array(PendingNote) },
    mode: "queue",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const store = yield* PendingNotes;

            return ({ notes }) => store.save(notes);
        }),
    );
}

class SubmitNote extends Command.Service<SubmitNote>()("cork/SubmitNote", {
    args: {
        retryId: Schema.NullOr(NoteSubmissionId),
        name: Draft.fields.name,
        body: Draft.fields.body,
        turnstileToken: Schema.Redacted(Schema.String),
    },
    success: CorkMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* PortfolioApi;

            return ({ retryId, name, body, turnstileToken }) =>
                Effect.gen(function* () {
                    // One id per draft: a retry of the same text reuses it, so the Worker can drop duplicates.
                    const id = retryId ?? (yield* Effect.sync(newSubmissionId));
                    const draft = { id, name, body };

                    const failed = (reason: Failure) =>
                        CorkMessage.FailedSubmitNote({ reason, draft });

                    return yield* api
                        .submitNote({
                            id,
                            name,
                            body,
                            turnstileToken: Redacted.value(turnstileToken),
                        })
                        .pipe(
                            Effect.flatMap((response): Effect.Effect<CorkMessage> =>
                                response.id === id
                                    ? Effect.map(DateTime.now, (now) =>
                                          CorkMessage.SucceededSubmitNote({
                                              note: {
                                                  ...draft,
                                                  submittedAt: DateTime.formatIso(now),
                                              },
                                          }),
                                      )
                                    : Effect.succeed(failed("unavailable")),
                            ),
                            Effect.catchTag("NoteSubmissionError", (error) =>
                                Effect.succeed(failed(error.reason)),
                            ),
                        );
                });
        }),
    );
}

class TurnstileUnavailable extends Schema.TaggedError<
    TurnstileUnavailable,
    { readonly brand: unique symbol }
>()("TurnstileUnavailable", {
    cause: Schema.Defect(),
}) {}

const loadTurnstile = Effect.callback<TurnstileApi, TurnstileUnavailable>((resume) => {
    const loaded = window.turnstile;

    if (loaded !== undefined) {
        resume(Effect.succeed(loaded));

        return;
    }

    const script = document.querySelector<HTMLScriptElement>(`script[src="${turnstileScript}"]`);

    if (script === null) {
        resume(Effect.fail(TurnstileUnavailable.make({ cause: "Turnstile script missing" })));

        return;
    }

    const settle = () =>
        resume(
            Effect.fromOption(Option.fromNullishOr(window.turnstile)).pipe(
                Effect.mapError((cause) => TurnstileUnavailable.make({ cause })),
            ),
        );

    const fail = () =>
        resume(
            Effect.fail(
                TurnstileUnavailable.make({ cause: "The Turnstile script failed to load." }),
            ),
        );

    script.addEventListener("load", settle, { once: true });
    script.addEventListener("error", fail, { once: true });

    return Effect.sync(() => {
        script.removeEventListener("load", settle);
        script.removeEventListener("error", fail);
    });
}).pipe(Effect.timeout("15 seconds"));

/** Renders one Turnstile challenge into the element; a new `attempt` key remounts it for a fresh single-use token. */
const RenderTurnstile = Mount.makeStream(
    "RenderTurnstile",
    { args: { siteKey: TurnstileSiteKey } },
    (node: HTMLElement, { siteKey }) =>
        Stream.callback<CorkMessage>(
            Effect.fnUntraced(function* (queue) {
                const send = (message: CorkMessage) =>
                    Effect.sync(() => Queue.offerUnsafe(queue, message));

                const api = yield* Effect.result(loadTurnstile);

                if (Result.isFailure(api)) {
                    yield* Effect.logWarning("Turnstile did not load", api.failure);
                    yield* send(CorkMessage.FailedTurnstile());

                    return;
                }

                yield* Effect.acquireRelease(
                    Effect.try({
                        try: () =>
                            api.success.render(node, {
                                sitekey: siteKey,
                                action: TURNSTILE_ACTION,
                                theme: "light",
                                size: node.clientWidth < 300 ? "compact" : "flexible",
                                callback: (token) =>
                                    Queue.offerUnsafe(
                                        queue,
                                        CorkMessage.ReceivedTurnstileToken({
                                            token: Redacted.make(token),
                                        }),
                                    ),
                                "expired-callback": () =>
                                    Queue.offerUnsafe(queue, CorkMessage.ExpiredTurnstileToken()),
                                "error-callback": () =>
                                    Queue.offerUnsafe(queue, CorkMessage.ExpiredTurnstileToken()),
                            }),
                        catch: (cause) => TurnstileUnavailable.make({ cause }),
                    }),
                    (widget) => Effect.sync(() => api.success.remove(widget)),
                ).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("Turnstile did not render", error),
                    ),
                    Effect.catch(() => send(CorkMessage.FailedTurnstile())),
                );
            }),
        ),
);

const NoteField = Html.ref("NoteField", "textarea");

const AddButton = Html.ref("AddButton", "button");

const CloseButton = Html.ref("CloseButton", "button");

const DoneButton = Html.ref("DoneButton", "button");

const NoteButton = Html.ref("NoteButton", "button");

const pinnedOn = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
});

const newestFirst = Order.mapInput(
    Order.flip(Order.String),
    (note: VisitorNote) => note.approvedAt,
);

const failureText: Record.ReadonlyRecord<Failure, string> = {
    invalid: `Your note needs some text, up to ${NOTE_BODY_MAX} characters.`,
    verification: "Finish the verification first, then send your note.",
    unconfigured: "Posting isn't set up on this site yet, so notes can't be sent right now.",
    forbidden: "This site can't send notes right now.",
    throttled: "That's a lot of notes. Please try again in a little while.",
    unavailable: "Sending failed. Your note is still here, so please try again.",
};

/**
 * A stable sticky colour (sheet column), tilt, scatter offset and size for each note id, so a note keeps its
 * look as others are pinned around it. `--dx`, `--dy` and `--ds` run from -1 to 1 and are scaled in CSS.
 */
function look(id: string) {
    const hash = Hash.string(id) >>> 0;
    const mixed = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) >>> 0;
    const spread = (shift: number) => ((mixed >>> shift) & 63) / 31.5 - 1;

    return {
        ...sticky(hash % 8, 0, Math.round(spread(0) * 15) / 2),
        "--dx": spread(6).toFixed(2),
        "--dy": spread(12).toFixed(2),
        "--ds": spread(18).toFixed(2),
    };
}

/** Longer notes get a smaller hand, so most notes read in full without opening them. */
function fit(body: string) {
    const length = body.length + 16 * (Str.split(body, "\n").length - 1);

    if (length <= 40) {
        return "is-short";
    }

    return length > 64 && "is-long";
}

type NoteStep = (index: number, last: number) => number;

/** Board keys that move focus between notes: Left/Right step through them, Home/End jump to either end. */
const noteSteps = {
    ArrowLeft: (index) => index - 1,
    ArrowRight: (index) => index + 1,
    Home: () => 0,
    End: (_, last) => last,
} satisfies Record.ReadonlyRecord<string, NoteStep>;

/** Text colour per Sticky-sheet column, darkened from each sticky's own outline colour for contrast. */
const inks = [
    "#6b4512",
    "#6d2522",
    "#0f4d3e",
    "#173b60",
    "#3f2a5e",
    "#6b2e17",
    "#6e2343",
    "#3a4e1a",
];

/** Style for one Sticky-sheet cell: column (colour), row (blank, lines, icon) and tilt in degrees. */
function sticky(col: number, row: number, tilt: number) {
    return {
        "--col": String(col),
        "--row": String(row),
        "--tilt": `${tilt}deg`,
        "--note-ink": inks[col],
    };
}

const CorkDef = Html.component({
    name: "Cork",
    model: CorkModel,
    message: CorkMessage,
    queries: {
        site: {
            query: GetSiteContent,
            args: () => ({}),
            onChange: (result) =>
                Option.match(
                    Option.filter(
                        AsyncResult.value(result),
                        ({ freshness }) => freshness === "live",
                    ),
                    {
                        onNone: () => undefined,
                        onSome: ({ content }) =>
                            CorkMessage.ReceivedApprovedNotes({
                                ids: Arr.map(content.notes, (note) => note.id),
                            }),
                    },
                ),
        },
    },
});

const closeComposer = CorkDef.update(($) =>
    $.evolve(
        $.model.status === "sent"
            ? { composing: false, status: "idle", name: "", body: "", draft: null }
            : { composing: false },
    ).run(HtmlCommand.Focus.make({ ref: AddButton }).pipe(Command.asNoop)),
);

const closeNote = CorkDef.update(($) =>
    Option.match(Option.fromNullishOr($.model.reading), {
        onNone: () => $.model,
        onSome: (id) =>
            $.evolve({ reading: null }).run(
                HtmlCommand.Focus.make({ ref: NoteButton.at(id) }).pipe(Command.asNoop),
            ),
    }),
);

const submittedNote = CorkDef.update("SubmittedNote", ($) => {
    const { model } = $;
    const body = Option.getOrNull(normalizeNoteText(model.body));
    const name = Option.getOrNull(normalizeNoteName(model.name));

    if (model.status === "sending" || model.status === "sent") {
        return model;
    }

    if (Option.isNone(turnstileSiteKey)) {
        return $.evolve({ status: "failed", failure: "unconfigured" });
    }

    if (body === null || body.length > NOTE_BODY_MAX || (name?.length ?? 0) > NOTE_NAME_MAX) {
        return $.evolve({ status: "failed", failure: "invalid" });
    }

    if (model.token === null) {
        return $.evolve({ status: "failed", failure: "verification" });
    }

    const retryId =
        model.draft !== null && model.draft.body === body && model.draft.name === name
            ? model.draft.id
            : null;

    return $.evolve({ status: "sending", failure: null }).run(
        SubmitNote.make({ retryId, name, body, turnstileToken: model.token }),
    );
});

// Turnstile tokens are single-use: every answer clears the token and remounts the challenge.
const freshChallenge = {
    token: null,
    turnstile: "loading",
    attempt: (attempt: number) => attempt + 1,
} as const;

/** The visitor corkboard: approved notes from the portfolio API, plus a moderated, Turnstile-checked composer. */
export const Cork = CorkDef.make({
    init: ($) =>
        $.set({
            composing: false,
            reading: null,
            name: "",
            body: "",
            token: null,
            turnstile: "loading",
            attempt: 0,
            status: "idle",
            failure: null,
            draft: null,
            pending: [],
        }).run(LoadPendingNotes.make()),
    update: {
        ClickedAddNote: ($) =>
            $.evolve({ composing: true, reading: null }).run(
                HtmlCommand.Focus.make({ ref: NoteField }).pipe(Command.asNoop),
            ),
        ClickedCloseComposer: closeComposer,
        ClickedNote: ($, { id }) =>
            $.evolve({ reading: id, composing: false }).run(
                HtmlCommand.Focus.make({ ref: CloseButton }).pipe(Command.asNoop),
            ),
        ClickedCloseNote: closeNote,
        ClickedRetry: ($) => $.run(RefreshPortfolio.make()),
        PressedEscape: ($) => ($.model.composing ? $.combine(closeComposer) : $.combine(closeNote)),
        SteppedToNote: ($, { id }) =>
            $.run(HtmlCommand.Focus.make({ ref: NoteButton.at(id) }).pipe(Command.asNoop)),
        UpdatedName: ($, { value }) =>
            $.evolve({
                name: value,
                status: $.model.status === "failed" ? "idle" : $.model.status,
            }),
        UpdatedBody: ($, { value }) =>
            $.evolve({
                body: value,
                status: $.model.status === "failed" ? "idle" : $.model.status,
            }),
        SubmittedNote: submittedNote,
        ReceivedTurnstileToken: ($, { token }) =>
            $.evolve({
                token,
                turnstile: "ready",
                failure: $.model.failure === "verification" ? null : $.model.failure,
            }),
        ExpiredTurnstileToken: ($) => $.evolve({ token: null }),
        FailedTurnstile: ($) => $.evolve({ token: null, turnstile: "unavailable" }),
        SucceededSubmitNote: ($, { note }) => {
            const pending = Arr.prepend(
                Arr.filter($.model.pending, (existing) => existing.id !== note.id),
                note,
            );

            return $.evolve({
                ...freshChallenge,
                status: "sent",
                failure: null,
                draft: null,
                pending,
            }).run(
                SavePendingNotes.make({ notes: pending }),
                HtmlCommand.Focus.make({ ref: DoneButton }).pipe(Command.asNoop),
            );
        },
        FailedSubmitNote: ($, { reason, draft }) =>
            $.evolve({ ...freshChallenge, status: "failed", failure: reason, draft }),
        LoadedPendingNotes: ($, { notes }) =>
            $.evolve({
                pending: (current) =>
                    Arr.appendAll(
                        current,
                        Arr.filter(
                            notes,
                            (note) => !Arr.some(current, (existing) => existing.id === note.id),
                        ),
                    ),
            }),
        ReceivedApprovedNotes: ($, { ids }) => {
            const pending = Arr.filter($.model.pending, (note) => !ids.includes(note.id));

            return pending.length === $.model.pending.length
                ? $.model
                : $.evolve({ pending }).run(SavePendingNotes.make({ notes: pending }));
        },
    },
    view: (h, model) => {
        const reading = AsyncResult.value(h.queries.site);
        const busy = AsyncResult.isWaiting(h.queries.site);
        const covered = model.composing || model.reading !== null ? "" : undefined;

        return h.section
            .class("cork")
            .attrs({ "aria-labelledby": "cork-title" })
            .style({
                "--board": `url("${sprite("Corkboard-empty.webp")}")`,
                "--sticky": `url("${sprite("Sticky-sheet.webp")}")`,
            })
            .on(
                "keydown",
                ({ key }) =>
                    key === "Escape" && covered !== undefined
                        ? CorkMessage.PressedEscape()
                        : undefined,
                { preventDefault: true },
            )
            .children(
                h.header
                    .class("cork-header")
                    .attr("inert", covered)
                    .children(
                        h.div
                            .class("cork-heading")
                            .children(
                                h.h2.id("cork-title").class("cork-title").children("Visitor notes"),
                                BoardStatus(h, reading, model.pending.length),
                            ),
                        Option.isSome(turnstileSiteKey) &&
                            h.button
                                .ref(AddButton)
                                .class("cork-add")
                                .attrs({ type: "button", "aria-haspopup": "dialog" })
                                .on("click", CorkMessage.ClickedAddNote())
                                .children(
                                    h.span
                                        .class("cork-sticky-icon")
                                        .attr("aria-hidden", "true")
                                        .style(sticky(2, 2, 0)),
                                    "Add a note",
                                ),
                    ),
                h.div
                    .class("cork-body")
                    .attrs({ "aria-busy": busy ? "true" : "false", inert: covered })
                    .children(
                        Board(h, reading, model.pending, Option.fromNullishOr(model.reading)),
                    ),
                model.composing && Composer(h, model),
                Option.match(Option.fromNullishOr(model.reading), {
                    onNone: () => null,
                    onSome: (id) => Reader(h, id, reading, model.pending),
                }),
            );
    },
}).pipe(
    Component.provide([
        SubmitNote.layer,
        Layer.mergeAll(LoadPendingNotes.layer, SavePendingNotes.layer).pipe(
            Layer.provide(PendingNotes.layer),
        ),
        RefreshPortfolio.layer,
    ]),
);

type CorkH = Html.H<CorkMessage>;

function BoardStatus(h: CorkH, reading: Option.Option<SiteReading>, pendingCount: number) {
    return Option.match(reading, {
        onNone: () => h.p.class("cork-status").children("Pinning notes…"),
        onSome: ({ content, freshness }) =>
            h.p
                .class("cork-status")
                .children(
                    `${content.notes.length} ${content.notes.length === 1 ? "note" : "notes"}`,
                    pendingCount > 0 && ` · ${pendingCount} waiting for review`,
                    freshness === "saved" && " · saved copy",
                ),
    });
}

interface BoardOrder {
    /** Note ids in board order: this visitor's waiting notes first, then approved notes, newest first. */
    readonly ids: ReadonlyArray<EntryId>;
    readonly waiting: number;
    readonly open: Option.Option<EntryId>;
}

function StickyNote(h: CorkH, note: VisitorNote | PendingNote, index: number, board: BoardOrder) {
    const isPending = index < board.waiting;

    return h.li
        .key(note.id)
        .class("cork-pin", Option.contains(board.open, note.id) && "is-lifted")
        .style({ ...look(note.id), "--z": String(board.ids.length - index) })
        .children(
            h.button
                .ref(NoteButton.at(note.id))
                .class("cork-note", isPending && "is-pending", fit(note.body))
                .attrs({ type: "button", "aria-haspopup": "dialog" })
                .on("click", CorkMessage.ClickedNote({ id: note.id }))
                .on(
                    "keydown",
                    ({ key, ctrl, alt, meta, shift }) =>
                        ctrl || alt || meta || shift
                            ? undefined
                            : Option.getOrUndefined(
                                  Record.get<string, NoteStep>(noteSteps, key).pipe(
                                      Option.flatMap((step) =>
                                          Arr.get(board.ids, step(index, board.ids.length - 1)),
                                      ),
                                      Option.filter((id) => id !== note.id),
                                      Option.map((id) => CorkMessage.SteppedToNote({ id })),
                                  ),
                              ),
                    { preventDefault: true },
                )
                .children(
                    isPending && h.span.class("cork-pending").children("Waiting for review"),
                    h.span.class("cork-note-body").children(note.body),
                    h.span.class("cork-note-name").children(`— ${note.name ?? "Anonymous"}`),
                ),
        );
}

function Message(
    h: CorkH,
    col: number,
    text: string,
    ...actions: ReadonlyArray<View.Content<CorkMessage>>
) {
    return h.li
        .class("cork-pin", "cork-message")
        .style(sticky(col, 0, -1.5))
        .children(
            h.div
                .class("cork-note")
                .children(h.span.class("cork-note-body").children(text), actions),
        );
}

function Board(
    h: CorkH,
    reading: Option.Option<SiteReading>,
    pending: ReadonlyArray<PendingNote>,
    open: Option.Option<EntryId>,
) {
    return Option.match(reading, {
        onNone: () =>
            h.ul
                .class("cork-notes")
                .attr("aria-label", "Loading notes")
                .children(
                    Arr.map([0, 3, 4], (col) =>
                        h.li
                            .key(`skeleton-${col}`)
                            .class("cork-pin", "cork-skeleton")
                            .attr("aria-hidden", "true")
                            .style(sticky(col, 1, col - 2)),
                    ),
                ),
        onSome: ({ content, freshness }) => {
            const approved = Arr.sort(content.notes, newestFirst);

            const waiting = Arr.filter(
                pending,
                (mine) => !Arr.some(approved, (note) => note.id === mine.id),
            );

            const notes = [...waiting, ...approved];

            const board: BoardOrder = {
                ids: Arr.map(notes, (note) => note.id),
                waiting: waiting.length,
                open,
            };

            return h.ul
                .class("cork-notes")
                .attr("aria-label", "Notes")
                .children(
                    freshness === "offline" &&
                        Message(
                            h,
                            1,
                            "Couldn't reach the notes board.",
                            h.button
                                .attr("type", "button")
                                .class("cork-link")
                                .on("click", CorkMessage.ClickedRetry())
                                .children("Try again"),
                        ),
                    freshness !== "offline" &&
                        approved.length === 0 &&
                        waiting.length === 0 &&
                        Message(h, 0, "No notes yet. Be the first to leave one."),
                    Arr.map(notes, (note, index) => StickyNote(h, note, index, board)),
                );
        },
    });
}

function Reader(
    h: CorkH,
    id: EntryId,
    reading: Option.Option<SiteReading>,
    pending: ReadonlyArray<PendingNote>,
) {
    const approved = Option.flatMap(reading, ({ content }) =>
        Arr.findFirst(content.notes, (note) => note.id === id),
    );

    const mine = Arr.findFirst(pending, (note) => note.id === id);

    const note = Option.orElse(
        Option.map(approved, (found): VisitorNote | PendingNote => found),
        () => mine,
    );

    return Option.match(note, {
        onNone: () => null,
        onSome: (found) =>
            h.div.class("cork-overlay").children(
                h.div.class("cork-scrim").on("click", CorkMessage.ClickedCloseNote()),
                h.div
                    .class("cork-sticky", "cork-reader")
                    .attrs({
                        role: "dialog",
                        "aria-modal": "true",
                        "aria-labelledby": "cork-reader-name",
                    })
                    .style(look(found.id))
                    .children(
                        h.p.class("cork-reader-body").children(found.body),
                        h.p
                            .id("cork-reader-name")
                            .class("cork-note-name")
                            .children(`— ${found.name ?? "Anonymous"}`),
                        h.p.class("cork-reader-date").children(
                            Option.match(approved, {
                                onNone: () => "Waiting for review",
                                onSome: ({ approvedAt }) =>
                                    `Pinned ${DateTime.formatIntl(DateTime.makeUnsafe(approvedAt), pinnedOn)}`,
                            }),
                        ),
                        h.button
                            .ref(CloseButton)
                            .class("cork-button")
                            .attr("type", "button")
                            .on("click", CorkMessage.ClickedCloseNote())
                            .children("Close"),
                    ),
            ),
    });
}

function feedback(model: CorkModel): string {
    if (model.status === "sending") {
        return "Sending…";
    }

    if (Option.isNone(turnstileSiteKey)) {
        return failureText.unconfigured;
    }

    if (model.turnstile === "unavailable") {
        return "The verification check couldn't load, so notes can't be sent right now.";
    }

    return model.status === "failed" && model.failure !== null ? failureText[model.failure] : "";
}

function Composer(h: CorkH, model: CorkModel) {
    const sending = model.status === "sending";

    return h.div.class("cork-overlay").children(
        h.div.class("cork-scrim").on("click", CorkMessage.ClickedCloseComposer()),
        model.status === "sent"
            ? h.div
                  .class("cork-sticky", "cork-composer")
                  .attrs({
                      role: "dialog",
                      "aria-modal": "true",
                      "aria-labelledby": "cork-sent-title",
                  })
                  .style(sticky(0, 0, 0))
                  .children(
                      h.span
                          .class("cork-sticky-icon", "is-large")
                          .attr("aria-hidden", "true")
                          .style(sticky(5, 2, 0)),
                      h.h3
                          .id("cork-sent-title")
                          .class("cork-form-title")
                          .children("Sent for review."),
                      h.p
                          .class("cork-form-text")
                          .attr("role", "status")
                          .children(
                              "Your note is pinned here for you. Everyone else sees it once it's approved.",
                          ),
                      h.div
                          .class("cork-actions")
                          .children(
                              h.button
                                  .ref(DoneButton)
                                  .class("cork-button", "is-primary")
                                  .attr("type", "button")
                                  .on("click", CorkMessage.ClickedCloseComposer())
                                  .children("Done"),
                          ),
                  )
            : h.form
                  .class("cork-sticky", "cork-composer")
                  .attrs({
                      role: "dialog",
                      "aria-modal": "true",
                      "aria-labelledby": "cork-form-title",
                  })
                  .style(sticky(0, 0, 0))
                  .on("submit", CorkMessage.SubmittedNote())
                  .children(
                      h.h3
                          .id("cork-form-title")
                          .class("cork-form-title")
                          .children("Leave a little note."),
                      h.p
                          .class("cork-form-text")
                          .children(
                              "Your note will be public after approval. Please keep it kind.",
                          ),
                      h.label.class("cork-field").children(
                          h.span.class("cork-label").children("Name (optional)"),
                          h.input
                              .class("cork-input")
                              .attrs({
                                  name: "name",
                                  autocomplete: "nickname",
                                  maxlength: String(NOTE_NAME_MAX),
                                  placeholder: "How should it be signed?",
                              })
                              .value(model.name)
                              .disabled(sending)
                              .on("input", ({ value }) => CorkMessage.UpdatedName({ value })),
                      ),
                      h.label.class("cork-field").children(
                          h.span
                              .class("cork-label")
                              .children(
                                  "Your note",
                                  h.span
                                      .class("cork-count")
                                      .attr("aria-hidden", "true")
                                      .children(`${model.body.length} / ${NOTE_BODY_MAX}`),
                              ),
                          h.textarea
                              .ref(NoteField)
                              .class("cork-input", "cork-textarea")
                              .attrs({
                                  name: "body",
                                  rows: "3",
                                  maxlength: String(NOTE_BODY_MAX),
                                  placeholder: "Leave a thought or say hello…",
                                  "aria-description": `Up to ${NOTE_BODY_MAX} characters.`,
                              })
                              .value(model.body)
                              .disabled(sending)
                              .on("input", ({ value }) => CorkMessage.UpdatedBody({ value })),
                      ),
                      model.turnstile !== "unavailable" &&
                          Option.match(turnstileSiteKey, {
                              onNone: () => null,
                              onSome: (siteKey) =>
                                  h.div
                                      .key(`turnstile-${model.attempt}`)
                                      .class("cork-turnstile")
                                      .onMount(RenderTurnstile({ siteKey })),
                          }),
                      h.p
                          .class("cork-feedback")
                          .attrs({ role: "status", "aria-live": "polite" })
                          .children(feedback(model)),
                      h.div.class("cork-actions").children(
                          h.button
                              .class("cork-button")
                              .attr("type", "button")
                              .on("click", CorkMessage.ClickedCloseComposer())
                              .children("Cancel"),
                          h.button
                              .class("cork-button", "is-primary")
                              .attr("type", "submit")
                              .disabled(sending || Option.isNone(turnstileSiteKey))
                              .children(sending ? "Sending…" : "Post note"),
                      ),
                  ),
    );
}
