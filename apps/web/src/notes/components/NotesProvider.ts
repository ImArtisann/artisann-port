import {
    ChallengeGeneration,
    FIRST_CHALLENGE,
    nextChallenge,
    TurnstileSiteKey,
} from "#domain/Challenge";
import { LocalNote, StoredLocalNotes } from "#domain/LocalNote";
import {
    normalizeNoteName,
    normalizeNoteText,
    VisitorNote,
} from "@artisann-port/portfolio-domain/content";
import {
    NOTE_BODY_MAX,
    NOTE_NAME_MAX,
    NoteSubmission,
    NoteSubmissionId,
    newSubmissionId,
} from "@artisann-port/presence/notes";
import { Command, Subscription, UiSchema, UiStruct } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { DateTime, Effect, Option, Random, Schema, Stream } from "effect";
import { notePoster } from "../../lib/api-client.ts";
import { reconcileOrder } from "../../lib/shuffle.ts";

const LOCAL_NOTES_KEY = "artisann:visitor-notes";

/** Where the shell swaps the mobile placement for the desktop one (Tailwind's `lg`). */
export const WIDE_VIEWPORT = "(min-width: 64rem)";

export const NotesPlacement = Schema.Literals(["desktop", "mobile"]);

export type NotesPlacement = typeof NotesPlacement.Type;

const ComposerField = Schema.Literals(["name", "body"]);

/** The composer field that has focus, and its selection when the browser reported one. */
export const ComposerFocus = Schema.Struct({
    field: ComposerField,
    start: Schema.NullOr(Schema.Finite),
    end: Schema.NullOr(Schema.Finite),
});

const Retry = Schema.Struct({ id: NoteSubmissionId, payload: Schema.String });

const SubmitState = Schema.Literals(["idle", "submitting", "sent", "failed"]);

const Direction = Schema.Literals([-1, 1]);

const Heights = Schema.Struct({
    desktop: Schema.NullOr(Schema.Finite),
    mobile: Schema.NullOr(Schema.Finite),
});

const decodeStoredNotes = Schema.decodeUnknownOption(StoredLocalNotes);

export const NotesProviderProps = Schema.Struct({
    notes: Schema.Array(VisitorNote),
    siteKey: TurnstileSiteKey,
    composerEnabled: Schema.Boolean,
});

export type NotesProviderProps = typeof NotesProviderProps.Type;

const NotesProviderModel = Schema.Struct({
    local: Schema.Array(LocalNote),
    order: Schema.Array(Schema.String),
    selectedId: Schema.NullOr(Schema.String),
    localLoaded: Schema.Boolean,
    composerPlacement: Schema.NullOr(NotesPlacement),
    name: Schema.String,
    body: Schema.String,
    retry: Schema.NullOr(Retry),
    submission: Schema.NullOr(NoteSubmission),
    submitState: SubmitState,
    feedback: Schema.String,
    token: Schema.NullOr(Schema.String),
    challengeGeneration: ChallengeGeneration,
    direction: Direction,
    heights: Heights,
    composerFocus: Schema.NullOr(ComposerFocus),
    handover: Schema.NullOr(ComposerFocus),
});

type NotesProviderModel = typeof NotesProviderModel.Type;

/** What each placement reads from the provider. */
export const NotesProviderShared = Schema.Struct({
    active: Schema.NullOr(LocalNote),
    count: Schema.Finite,
    localLoaded: Schema.Boolean,
    enabled: Schema.Boolean,
    siteKey: TurnstileSiteKey,
    composerPlacement: Schema.NullOr(NotesPlacement),
    name: Schema.String,
    body: Schema.String,
    verified: Schema.Boolean,
    submitState: SubmitState,
    feedback: Schema.String,
    challengeGeneration: ChallengeGeneration,
    direction: Direction,
    heights: Heights,
    /** The field to focus when the composer moves to another placement. */
    handover: Schema.NullOr(ComposerFocus),
});

export type NotesProviderShared = typeof NotesProviderShared.Type;

/** The messages a placement sends its provider, which are all of a placement's messages. */
export const NotesProviderRequests = {
    ClickedPrevious: {},
    ClickedNext: {},
    ClickedAddNote: { placement: NotesPlacement },
    RequestedCloseComposer: { placement: NotesPlacement },
    UpdatedName: { value: Schema.String },
    UpdatedBody: { value: Schema.String },
    ReceivedToken: { generation: ChallengeGeneration, token: Schema.String },
    /** Turnstile voided the generation's token: it expired, or the widget failed. */
    VoidedToken: { generation: ChallengeGeneration },
    SubmittedNoteForm: {},
    MeasuredNote: { placement: NotesPlacement, id: Schema.String, height: Schema.Finite },
    FocusedNameField: {},
    FocusedBodyField: {},
    BlurredNameField: {},
    BlurredBodyField: {},
    ChangedNameFieldSelection: {
        start: Schema.NullOr(Schema.Finite),
        end: Schema.NullOr(Schema.Finite),
    },
    ChangedBodyFieldSelection: {
        start: Schema.NullOr(Schema.Finite),
        end: Schema.NullOr(Schema.Finite),
    },
};

export const NotesProviderMessage = UiSchema.TaggedEnum({
    ...NotesProviderRequests,
    ChangedNotes: {},
    ChangedViewport: { wide: Schema.Boolean },
    CompletedLoadNotes: { notes: Schema.Array(LocalNote), order: Schema.Array(Schema.String) },
    CompletedPrepareSubmission: { submission: NoteSubmission, payload: Schema.String },
    SucceededSubmitNote: { submission: NoteSubmission, submittedAt: LocalNote.fields.submittedAt },
    FailedSubmitNote: { id: NoteSubmissionId },
});

export type NotesProviderMessage = typeof NotesProviderMessage.Type;

/** This browser's local notes; a corrupt copy reads as none. */
const readLocalNotes: Effect.Effect<ReadonlyArray<LocalNote>> = Effect.gen(function* () {
    if (!("localStorage" in globalThis)) return [];

    const stored = yield* Effect.try(() => globalThis.localStorage.getItem(LOCAL_NOTES_KEY));

    if (stored === null) return [];

    return Option.getOrElse(decodeStoredNotes(stored), () => []);
}).pipe(
    // Blocked browser storage must not disable notes for the current visit.
    Effect.catch((error) =>
        Effect.as(
            Effect.logWarning("Browser storage blocked reading the visitor notes", {
                error: error._tag,
            }),
            [],
        ),
    ),
);

export const LoadNotes = Command.make(
    "LoadNotes",
    { args: { approved: Schema.Array(Schema.String) } },
    ({ approved }) =>
        Effect.gen(function* () {
            const notes = yield* readLocalNotes;
            const approvedIds = new Set(approved);

            const ids = [
                ...notes.filter((note) => !approvedIds.has(note.id)).map((note) => note.id),
                ...approved,
            ];

            const order = yield* Random.shuffle(ids);

            return NotesProviderMessage.CompletedLoadNotes({ notes, order });
        }),
);

export const PersistNotes = Command.make(
    "PersistNotes",
    { args: { notes: Schema.Array(LocalNote) } },
    ({ notes }) =>
        Effect.gen(function* () {
            if (!("localStorage" in globalThis)) return;

            yield* Effect.try(() =>
                globalThis.localStorage.setItem(LOCAL_NOTES_KEY, JSON.stringify(notes)),
            ).pipe(
                Effect.catch((error) =>
                    Effect.logWarning("Browser storage refused the visitor notes", {
                        error: error._tag,
                    }).pipe(
                        // A stale approved copy must not reappear after an owner removes it.
                        Effect.andThen(
                            Effect.try(() => globalThis.localStorage.removeItem(LOCAL_NOTES_KEY)),
                        ),
                    ),
                ),
                // The shared Model remains authoritative for this visit without storage.
                Effect.catch((error) =>
                    Effect.logWarning("Browser storage kept stale visitor notes", {
                        error: error._tag,
                    }),
                ),
            );
        }),
);

export const PrepareSubmission = Command.make(
    "PrepareSubmission",
    {
        args: {
            id: Schema.NullOr(NoteSubmissionId),
            name: NoteSubmission.fields.name,
            body: NoteSubmission.fields.body,
            token: Schema.String,
            payload: Schema.String,
        },
    },
    ({ id, name, body, token, payload }) =>
        Effect.sync(() =>
            NotesProviderMessage.CompletedPrepareSubmission({
                submission: { id: id ?? newSubmissionId(), name, body, turnstileToken: token },
                payload,
            }),
        ),
);

/**
 * Sends one note, validates that the answer accepts this very note, and maps the outcome to a
 * provider message, logging and narrowing any failure to `FailedSubmitNote`.
 */
export class SubmitNote extends Command.Service<SubmitNote>()("notes/SubmitNote", {
    args: { submission: NoteSubmission },
    success: NotesProviderMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const postNote = yield* notePoster;

            return ({ submission }) =>
                Effect.gen(function* () {
                    const submittedAt = DateTime.formatIso(yield* DateTime.now);

                    return yield* postNote(submission).pipe(
                        Effect.tapError((error) =>
                            Effect.logWarning("The note submission failed", { error: error._tag }),
                        ),
                        Effect.match({
                            onFailure: () =>
                                NotesProviderMessage.FailedSubmitNote({ id: submission.id }),
                            onSuccess: (accepted) =>
                                accepted.id === submission.id
                                    ? NotesProviderMessage.SucceededSubmitNote({
                                          submission,
                                          submittedAt,
                                      })
                                    : NotesProviderMessage.FailedSubmitNote({ id: submission.id }),
                        }),
                    );
                });
        }),
    );
}

/** Whether a Turnstile answer is for the open composer's current, not yet submitted challenge. */
const answersChallenge = (model: NotesProviderModel, generation: ChallengeGeneration): boolean =>
    generation === model.challengeGeneration &&
    model.composerPlacement !== null &&
    model.submitState !== "submitting";

const isEnabled = (props: NotesProviderProps): boolean =>
    props.composerEnabled && props.siteKey.length > 0;

/** Drops local notes that are now approved and keeps the browse order of the rest. */
const reconcile = (
    notes: ReadonlyArray<VisitorNote>,
    model: NotesProviderModel,
): NotesProviderModel => {
    const approvedIds = new Set(notes.map((note) => note.id));

    const local = model.local.some((note) => approvedIds.has(note.id))
        ? model.local.filter((note) => !approvedIds.has(note.id))
        : model.local;

    const order = reconcileOrder(
        model.order,
        [...local.map((note) => note.id), ...notes.map((note) => note.id)],
        (id) => id,
    );

    const selectedId =
        model.selectedId !== null && order.includes(model.selectedId)
            ? model.selectedId
            : (order[0] ?? null);

    return local === model.local && order === model.order && selectedId === model.selectedId
        ? model
        : { ...model, local, order, selectedId };
};

const sharedOf = (props: NotesProviderProps, model: NotesProviderModel): NotesProviderShared => {
    const current = reconcile(props.notes, model);
    const activeId = current.selectedId ?? current.order[0];

    const active =
        props.notes.find((note) => note.id === activeId) ??
        current.local.find((note) => note.id === activeId);

    return {
        active:
            active === undefined
                ? null
                : {
                      id: active.id,
                      name: active.name,
                      body: active.body,
                      submittedAt: active.submittedAt,
                  },
        count: current.order.length,
        localLoaded: current.localLoaded,
        enabled: isEnabled(props),
        siteKey: props.siteKey,
        composerPlacement: current.composerPlacement,
        name: current.name,
        body: current.body,
        verified: current.token !== null,
        submitState: current.submitState,
        feedback: current.feedback,
        challengeGeneration: current.challengeGeneration,
        direction: current.direction,
        heights: current.heights,
        handover: current.handover,
    };
};

const editDraft = (model: NotesProviderModel, name: string, body: string): NotesProviderModel => {
    if (model.submitState === "submitting") return model;

    const payload = JSON.stringify({
        name: Option.getOrNull(normalizeNoteName(name)),
        body: Option.getOrNull(normalizeNoteText(body)),
    });

    return {
        ...model,
        name,
        body,
        retry: model.retry?.payload === payload ? model.retry : null,
        submitState: "idle",
        feedback: "",
    };
};

/**
 * Moves the selection through the order as the provider's props make it now. It commits the order
 * and the selection but not the pruned local notes, which only change where they are persisted.
 */
const step = (
    notes: ReadonlyArray<VisitorNote>,
    model: NotesProviderModel,
    delta: -1 | 1,
): NotesProviderModel => {
    const { order, selectedId } = reconcile(notes, model);

    if (order.length < 2) return model;

    const index = Math.max(
        0,
        order.findIndex((id) => id === selectedId),
    );

    return {
        ...model,
        order,
        selectedId: order[(index + delta + order.length) % order.length] ?? null,
        direction: delta,
    };
};

const NotesProviderDef = Html.component({
    name: "NotesProvider",
    props: NotesProviderProps,
    model: NotesProviderModel,
    message: NotesProviderMessage,
    shares: {
        value: ({ model, props }) => sharedOf(props, model),
        schema: NotesProviderShared,
        receives: [
            "ClickedPrevious",
            "ClickedNext",
            "ClickedAddNote",
            "RequestedCloseComposer",
            "UpdatedName",
            "UpdatedBody",
            "ReceivedToken",
            "VoidedToken",
            "SubmittedNoteForm",
            "MeasuredNote",
            "FocusedNameField",
            "FocusedBodyField",
            "BlurredNameField",
            "BlurredBodyField",
            "ChangedNameFieldSelection",
            "ChangedBodyFieldSelection",
        ],
    },
    // Drafts, pending note text and Turnstile tokens never go into history entries.
    restore: false,
});

const submittedNoteForm = NotesProviderDef.update("SubmittedNoteForm", ($) => {
    const model = $.model;

    if (
        !isEnabled($.props) ||
        model.composerPlacement === null ||
        model.submitState === "submitting" ||
        model.submitState === "sent"
    )
        return model;
    const name = normalizeNoteName(model.name);
    const body = normalizeNoteText(model.body);

    if (
        Option.isNone(body) ||
        body.value.length > NOTE_BODY_MAX ||
        Option.exists(name, (value) => value.length > NOTE_NAME_MAX)
    )
        return model;

    if (model.token === null)
        return UiStruct.evolve(model, {
            submitState: "failed",
            feedback: "Finish the verification first, then send your note.",
        });
    const payload = JSON.stringify({ name: Option.getOrNull(name), body: body.value });

    return $.evolve({ submitState: "submitting", feedback: "", token: null }).run(
        PrepareSubmission.make({
            id: model.retry?.payload === payload ? model.retry.id : null,
            name: Option.getOrNull(name),
            body: body.value,
            token: model.token,
            payload,
        }),
    );
});

/**
 * Owns everything both placements share: approved and local notes, their order and selection,
 * the draft, the Turnstile token and the submission, which survives closing the dialog. Its
 * props are live: a new `notes` array keeps the browse order and drops local notes that are now
 * approved.
 *
 * A headless owner can't take `Component.provide`, so the page that renders it provides
 * `SubmitNote.layer`, whose `HttpClient` the host provides. Shell wiring, all of it:
 *
 * 1. Provide `SubmitNote.layer` on the page component:
 *    `PageNoDeps.pipe(Component.provide(SubmitNote.layer))`.
 * 2. Render one `NotesProvider` whose `view` contains both placements, each keyed by its
 *    placement:
 *
 *    ```ts
 *    NotesProvider(h, {
 *        props: { notes: content.notes, siteKey, composerEnabled },
 *        view: () => page(
 *            Notes(h, { key: "desktop", props: { placement: "desktop" } }),
 *            Notes(h, { key: "mobile", props: { placement: "mobile" } }),
 *        ),
 *    });
 *    ```
 *
 * 3. Inject `styles` from `Notes.ts` into the document head.
 */
export const NotesProvider = NotesProviderDef.make({
    init: ($) =>
        $.set({
            local: [],
            order: $.props.notes.map((note) => note.id),
            selectedId: null,
            localLoaded: false,
            composerPlacement: null,
            name: "",
            body: "",
            retry: null,
            submission: null,
            submitState: "idle",
            feedback: "",
            token: null,
            challengeGeneration: FIRST_CHALLENGE,
            direction: 1,
            heights: { desktop: null, mobile: null },
            composerFocus: null,
            handover: null,
        }).run(LoadNotes.make({ approved: $.props.notes.map((note) => note.id) })),
    update: {
        ChangedNotes: ($) => {
            const next = reconcile($.props.notes, $.model);

            return $.model.localLoaded && next.local.length !== $.model.local.length
                ? $.set(next).run(PersistNotes.make({ notes: next.local }).pipe(Command.asNoop))
                : next;
        },
        CompletedLoadNotes: ($, { notes, order }) => {
            if ($.model.localLoaded) return $.model;

            const local = [
                ...$.model.local,
                ...notes.filter((note) => !$.model.local.some((current) => current.id === note.id)),
            ];

            const next = reconcile($.props.notes, { ...$.model, local, order, localLoaded: true });

            return $.set(next).run(PersistNotes.make({ notes: next.local }).pipe(Command.asNoop));
        },
        ClickedPrevious: ($) => step($.props.notes, $.model, -1),
        ClickedNext: ($) => step($.props.notes, $.model, 1),
        ClickedAddNote: ($, { placement }) =>
            $.model.composerPlacement !== null
                ? $.model
                : $.evolve({
                      composerPlacement: placement,
                      token: null,
                      challengeGeneration: nextChallenge,
                      composerFocus: null,
                      handover: null,
                  }),
        RequestedCloseComposer: ($, { placement }) =>
            $.model.composerPlacement === placement
                ? $.evolve({
                      composerPlacement: null,
                      token: null,
                      challengeGeneration: nextChallenge,
                      composerFocus: null,
                      handover: null,
                  })
                : $.model,
        ChangedViewport: ($, { wide }) => {
            const visible = wide ? "desktop" : "mobile";

            return $.model.composerPlacement === null || $.model.composerPlacement === visible
                ? $.model
                : $.evolve({
                      composerPlacement: visible,
                      token: null,
                      challengeGeneration: nextChallenge,
                      handover: $.model.composerFocus,
                  });
        },
        UpdatedName: ($, { value }) =>
            editDraft($.model, value.slice(0, NOTE_NAME_MAX), $.model.body),
        UpdatedBody: ($, { value }) =>
            editDraft($.model, $.model.name, value.slice(0, NOTE_BODY_MAX)),
        ReceivedToken: ($, { generation, token }) =>
            answersChallenge($.model, generation) ? $.evolve({ token }) : $.model,
        VoidedToken: ($, { generation }) =>
            answersChallenge($.model, generation) ? $.evolve({ token: null }) : $.model,
        SubmittedNoteForm: submittedNoteForm,
        CompletedPrepareSubmission: ($, { submission, payload }) =>
            $.model.submitState !== "submitting" || $.model.submission !== null
                ? $.model
                : $.evolve({ retry: { id: submission.id, payload }, submission }).run(
                      SubmitNote.make({ submission }),
                  ),
        SucceededSubmitNote: ($, { submission, submittedAt }) => {
            if ($.model.submission?.id !== submission.id) return $.model;

            const localNote = {
                id: submission.id,
                name: submission.name,
                body: submission.body,
                submittedAt,
            };

            const next = reconcile($.props.notes, {
                ...$.model,
                local: [localNote, ...$.model.local.filter((note) => note.id !== submission.id)],
                selectedId: submission.id,
                submission: null,
                submitState: "sent",
                feedback: "Shown here and sent for review. It will be public after approval.",
                token: null,
                challengeGeneration: nextChallenge($.model.challengeGeneration),
            });

            return $.set(next).run(PersistNotes.make({ notes: next.local }).pipe(Command.asNoop));
        },
        FailedSubmitNote: ($, { id }) =>
            $.model.submission?.id === id
                ? $.evolve({
                      submission: null,
                      submitState: "failed",
                      feedback: "Sending failed. Your note is still here — please try again.",
                      token: null,
                      challengeGeneration: nextChallenge,
                  })
                : $.model,
        MeasuredNote: ($, { placement, id, height }) => {
            const { order, selectedId } = reconcile($.props.notes, $.model);

            return (selectedId ?? order[0]) === id && $.model.heights[placement] !== height
                ? $.evolve({ heights: (heights) => ({ ...heights, [placement]: height }) })
                : $.model;
        },
        FocusedNameField: ($) =>
            $.evolve({ composerFocus: { field: "name", start: null, end: null } }),
        FocusedBodyField: ($) =>
            $.evolve({ composerFocus: { field: "body", start: null, end: null } }),
        BlurredNameField: ($) =>
            $.model.composerFocus?.field === "name" ? $.evolve({ composerFocus: null }) : $.model,
        BlurredBodyField: ($) =>
            $.model.composerFocus?.field === "body" ? $.evolve({ composerFocus: null }) : $.model,
        // A field's `selectionchange` can arrive after focus left it: only focus moves focus.
        ChangedNameFieldSelection: ($, { start, end }) =>
            $.model.composerFocus?.field === "name"
                ? $.evolve({ composerFocus: { field: "name", start, end } })
                : $.model,
        ChangedBodyFieldSelection: ($, { start, end }) =>
            $.model.composerFocus?.field === "body"
                ? $.evolve({ composerFocus: { field: "body", start, end } })
                : $.model,
    },
    subscriptions: ({ model, props }) => [
        Subscription.make(
            "notes",
            props.notes.map((note) => note.id),
            () => Stream.make(NotesProviderMessage.ChangedNotes()),
        ),
        // Each placement is hidden on the other side of this breakpoint, so an open composer
        // follows the visible one.
        model.composerPlacement !== null &&
            HtmlSubscription.onMediaQuery(WIDE_VIEWPORT, (wide) =>
                NotesProviderMessage.ChangedViewport({ wide }),
            ),
    ],
});
