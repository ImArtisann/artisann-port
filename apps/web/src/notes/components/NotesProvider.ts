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
    TURNSTILE_ACTION,
} from "@artisann-port/presence/notes";
import { Command, Mount, Subscription, UiSchema, UiStruct } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import {
    Cancel01Icon,
    ChevronLeftIcon,
    ChevronRightIcon,
    PlusSignIcon,
} from "@hugeicons-pro/core-solid-rounded";
import { DateTime, Effect, Option, Queue, Random, Schema, Stream } from "effect";
import { PortfolioHttp } from "../lib/api-client.ts";
import { reconcileOrder } from "../lib/shuffle.ts";

const LOCAL_NOTES_KEY = "artisann:visitor-notes";
const DIALOG_ID = "portfolio-note-composer";
/** Where the shell swaps the mobile placement for the desktop one (Tailwind's `lg`). */
const WIDE_VIEWPORT = "(min-width: 64rem)";

export const NotesPlacement = Schema.Literals(["desktop", "mobile"]);
export type NotesPlacement = typeof NotesPlacement.Type;

const LocalNote = Schema.Struct({
    id: VisitorNote.fields.id,
    name: VisitorNote.fields.name,
    body: VisitorNote.fields.body,
    submittedAt: VisitorNote.fields.submittedAt,
});
type LocalNote = typeof LocalNote.Type;
const Retry = Schema.Struct({ id: NoteSubmissionId, payload: Schema.String });
const SubmitState = Schema.Literals(["idle", "submitting", "sent", "failed"]);
const Direction = Schema.Literals([-1, 1]);
const Heights = Schema.Struct({
    desktop: Schema.NullOr(Schema.Finite),
    mobile: Schema.NullOr(Schema.Finite),
});
const ComposerField = Schema.Literals(["name", "body"]);
/** The composer field that has focus, and its selection when the browser reported one. */
const ComposerFocus = Schema.Struct({
    field: ComposerField,
    start: Schema.NullOr(Schema.Finite),
    end: Schema.NullOr(Schema.Finite),
});
const decodeStoredNotes = Schema.decodeUnknownOption(
    Schema.fromJsonString(Schema.Array(LocalNote)),
);

export const NotesProviderProps = Schema.Struct({
    notes: Schema.Array(VisitorNote),
    siteKey: Schema.String,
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
    challengeGeneration: Schema.Finite,
    direction: Direction,
    heights: Heights,
    composerFocus: Schema.NullOr(ComposerFocus),
    handover: Schema.NullOr(ComposerFocus),
});
type NotesProviderModel = typeof NotesProviderModel.Type;

/** What each placement reads from the provider. */
export const NotesState = Schema.Struct({
    active: Schema.NullOr(LocalNote),
    count: Schema.Finite,
    localLoaded: Schema.Boolean,
    enabled: Schema.Boolean,
    siteKey: Schema.String,
    composerPlacement: Schema.NullOr(NotesPlacement),
    name: Schema.String,
    body: Schema.String,
    verified: Schema.Boolean,
    submitState: SubmitState,
    feedback: Schema.String,
    challengeGeneration: Schema.Finite,
    direction: Direction,
    heights: Heights,
    /** The field to focus when the composer moves to another placement. */
    handover: Schema.NullOr(ComposerFocus),
});
export type NotesState = typeof NotesState.Type;

const placementCases = {
    ClickedPrevious: {},
    ClickedNext: {},
    ClickedAddNote: { placement: NotesPlacement },
    RequestedCloseComposer: { placement: NotesPlacement },
    FailedShowComposer: { placement: NotesPlacement },
    UpdatedName: { value: Schema.String },
    UpdatedBody: { value: Schema.String },
    ReceivedToken: { generation: Schema.Finite, token: Schema.NullOr(Schema.String) },
    SubmittedNoteForm: {},
    MeasuredNote: { placement: NotesPlacement, id: Schema.String, height: Schema.Finite },
    FocusedComposerField: { field: ComposerField },
    BlurredComposerField: { field: ComposerField },
    ChangedComposerSelection: {
        field: ComposerField,
        start: Schema.NullOr(Schema.Finite),
        end: Schema.NullOr(Schema.Finite),
    },
};

const NotesMessage = UiSchema.TaggedEnum(placementCases);

export const NotesProviderMessage = UiSchema.TaggedEnum({
    ...placementCases,
    ChangedNotes: {},
    ChangedViewport: { wide: Schema.Boolean },
    CompletedLoadNotes: { notes: Schema.Array(LocalNote), order: Schema.Array(Schema.String) },
    CompletedPrepareSubmission: { submission: NoteSubmission, payload: Schema.String },
    SucceededSubmitNote: { submission: NoteSubmission, submittedAt: LocalNote.fields.submittedAt },
    FailedSubmitNote: { id: NoteSubmissionId },
});
export type NotesProviderMessage = typeof NotesProviderMessage.Type;

const readLocalNotes = (): ReadonlyArray<LocalNote> => {
    if (!("localStorage" in globalThis)) return [];
    try {
        const stored = globalThis.localStorage.getItem(LOCAL_NOTES_KEY);
        if (stored === null) return [];
        return Option.getOrElse(decodeStoredNotes(stored), () => []);
    } catch {
        // Blocked browser storage must not disable notes for the current visit.
        return [];
    }
};

export const LoadNotes = Command.make(
    "LoadNotes",
    { args: { approved: Schema.Array(Schema.String) } },
    ({ approved }) =>
        Effect.gen(function* () {
            const notes = yield* Effect.sync(readLocalNotes);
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
        Effect.sync(() => {
            if (!("localStorage" in globalThis)) return;
            try {
                globalThis.localStorage.setItem(LOCAL_NOTES_KEY, JSON.stringify(notes));
            } catch {
                try {
                    // A stale approved copy must not reappear after an owner removes it.
                    globalThis.localStorage.removeItem(LOCAL_NOTES_KEY);
                } catch {
                    // The shared Model remains authoritative for this visit without storage.
                }
            }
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

export class SubmitNote extends Command.Service<SubmitNote>()("notes/SubmitNote", {
    args: { submission: NoteSubmission },
    success: NotesProviderMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;
            return ({ submission }) =>
                Effect.gen(function* () {
                    const submittedAt = DateTime.formatIso(yield* DateTime.now);
                    return yield* http.submitNote(submission).pipe(
                        Effect.match({
                            onFailure: () =>
                                NotesProviderMessage.FailedSubmitNote({ id: submission.id }),
                            onSuccess: (accepted) =>
                                accepted.status === "pending" && accepted.id === submission.id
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

const stateOf = (props: NotesProviderProps, model: NotesProviderModel): NotesState => {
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
        name: normalizeNoteName(name),
        body: normalizeNoteText(body),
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
        value: ({ model, props }) => stateOf(props, model),
        schema: NotesState,
        receives: [
            "ClickedPrevious",
            "ClickedNext",
            "ClickedAddNote",
            "RequestedCloseComposer",
            "FailedShowComposer",
            "UpdatedName",
            "UpdatedBody",
            "ReceivedToken",
            "SubmittedNoteForm",
            "MeasuredNote",
            "FocusedComposerField",
            "BlurredComposerField",
            "ChangedComposerSelection",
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
    if (body === null || body.length > NOTE_BODY_MAX || (name?.length ?? 0) > NOTE_NAME_MAX)
        return model;
    if (model.token === null)
        return UiStruct.evolve(model, {
            submitState: "failed",
            feedback: "Finish the verification first, then send your note.",
        });
    const payload = JSON.stringify({ name, body });
    return $.evolve({ submitState: "submitting", feedback: "", token: null }).run(
        PrepareSubmission.make({
            id: model.retry?.payload === payload ? model.retry.id : null,
            name,
            body,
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
 * Shell wiring, all of it:
 *
 * 1. Provide `SubmitNote.layer` at the root, beside `PortfolioHttp`, which it needs:
 *    `Root.pipe(Component.provide(SubmitNote.layer.pipe(Layer.provide(portfolioHttp))))`.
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
 * 3. Inject `styles` into the document head.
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
            challengeGeneration: 0,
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
                      challengeGeneration: (generation) => generation + 1,
                      composerFocus: null,
                      handover: null,
                  }),
        RequestedCloseComposer: ($, { placement }) =>
            $.model.composerPlacement === placement
                ? $.evolve({
                      composerPlacement: null,
                      token: null,
                      challengeGeneration: (generation) => generation + 1,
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
                      challengeGeneration: (generation) => generation + 1,
                      handover: $.model.composerFocus,
                  });
        },
        FailedShowComposer: ($, { placement }) =>
            $.model.composerPlacement === placement
                ? $.evolve({ composerPlacement: null, token: null, handover: null })
                : $.model,
        UpdatedName: ($, { value }) =>
            editDraft($.model, value.slice(0, NOTE_NAME_MAX), $.model.body),
        UpdatedBody: ($, { value }) =>
            editDraft($.model, $.model.name, value.slice(0, NOTE_BODY_MAX)),
        ReceivedToken: ($, { generation, token }) =>
            generation === $.model.challengeGeneration &&
            $.model.composerPlacement !== null &&
            $.model.submitState !== "submitting"
                ? $.evolve({ token })
                : $.model,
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
                challengeGeneration: $.model.challengeGeneration + 1,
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
                      challengeGeneration: (generation) => generation + 1,
                  })
                : $.model,
        MeasuredNote: ($, { placement, id, height }) => {
            const { order, selectedId } = reconcile($.props.notes, $.model);
            return (selectedId ?? order[0]) === id && $.model.heights[placement] !== height
                ? $.evolve({ heights: (heights) => ({ ...heights, [placement]: height }) })
                : $.model;
        },
        FocusedComposerField: ($, { field }) =>
            $.evolve({ composerFocus: { field, start: null, end: null } }),
        BlurredComposerField: ($, { field }) =>
            $.model.composerFocus?.field === field ? $.evolve({ composerFocus: null }) : $.model,
        ChangedComposerSelection: ($, { field, start, end }) =>
            $.evolve({ composerFocus: { field, start, end } }),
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

interface TurnstileApi {
    render: (
        container: HTMLElement,
        options: {
            sitekey: string;
            action: string;
            callback: (token: string) => void;
            "expired-callback": () => void;
            "error-callback": () => void;
        },
    ) => string;
    remove: (widgetId: string) => void;
    ready: (callback: () => void) => void;
}

const turnstileApi = (): TurnstileApi | undefined => {
    const scope: object = globalThis;
    if (!("turnstile" in scope) || scope.turnstile === undefined) return undefined;
    // SAFETY: Cloudflare's explicit-render script installs `turnstile` with this contract.
    const api = scope.turnstile as TurnstileApi;
    return api;
};

const ChallengeToken = Schema.Struct({
    generation: Schema.Finite,
    token: Schema.NullOr(Schema.String),
});
type ChallengeToken = typeof ChallengeToken.Type;

export const RenderChallenge = Mount.makeStream(
    "RenderChallenge",
    { args: { siteKey: Schema.String, generation: Schema.Finite } },
    (element: HTMLElement, { siteKey, generation }) =>
        Stream.callback<ChallengeToken>((queue) =>
            Effect.acquireRelease(
                Effect.sync(() => {
                    let active = true;
                    let widgetId: string | null = null;
                    let timer: number | undefined;
                    const emit = (token: string | null) => {
                        if (active) Queue.offerUnsafe(queue, { generation, token });
                    };
                    const render = () => {
                        if (!active || widgetId !== null) return;
                        const api = turnstileApi();
                        if (api === undefined) return;
                        try {
                            widgetId = api.render(element, {
                                sitekey: siteKey,
                                action: TURNSTILE_ACTION,
                                callback: emit,
                                "expired-callback": () => emit(null),
                                "error-callback": () => emit(null),
                            });
                        } catch {
                            emit(null);
                        }
                    };
                    const tick = () => {
                        if (!active || widgetId !== null) return;
                        const api = turnstileApi();
                        if (api !== undefined) {
                            try {
                                api.ready(render);
                            } catch {
                                render();
                            }
                        }
                        if (active && widgetId === null) timer = window.setTimeout(tick, 100);
                    };
                    tick();
                    return () => {
                        active = false;
                        window.clearTimeout(timer);
                        if (widgetId !== null) {
                            try {
                                turnstileApi()?.remove(widgetId);
                            } catch {
                                // A third-party teardown failure must not keep the modal open.
                            }
                        }
                    };
                }),
                (cleanup) => Effect.sync(cleanup),
            ),
        ),
);

const scrollLock = { count: 0, overflow: "", paddingRight: "" };

const isIOS = (): boolean => {
    const { platform, maxTouchPoints } = window.navigator;
    return /iPhone/iu.test(platform) || (/Mac/iu.test(platform) && maxTouchPoints > 0);
};

const preventPageTouchMove = (event: TouchEvent): void => {
    let current = event.composedPath()[0];
    while (current instanceof Element && current !== document.documentElement) {
        const { overflowY } = window.getComputedStyle(current);
        if (
            (overflowY === "auto" || overflowY === "scroll") &&
            current.scrollHeight > current.clientHeight
        )
            return;
        current = current.parentElement ?? undefined;
    }
    event.preventDefault();
};

/** Locks page scroll, compensating for the scrollbar; nested locks are counted. */
const lockScroll = (): void => {
    const { documentElement } = document;
    const { style } = documentElement;
    if (scrollLock.count === 0) {
        scrollLock.overflow = style.overflow;
        scrollLock.paddingRight = style.paddingRight;
        const scrollbarWidth = window.innerWidth - documentElement.clientWidth;
        style.overflow = "hidden";
        if (scrollbarWidth > 0) style.paddingRight = `${scrollbarWidth}px`;
        if (isIOS())
            document.addEventListener("touchmove", preventPageTouchMove, { passive: false });
    }
    scrollLock.count += 1;
};

const unlockScroll = (): void => {
    scrollLock.count = Math.max(0, scrollLock.count - 1);
    if (scrollLock.count > 0) return;
    const { style } = document.documentElement;
    style.overflow = scrollLock.overflow;
    style.paddingRight = scrollLock.paddingRight;
    document.removeEventListener("touchmove", preventPageTouchMove);
};

const restoreTrigger = (placement: NotesPlacement): void => {
    const preferred = document.getElementById(`portfolio-note-trigger-${placement}`);
    const other = document.getElementById(
        `portfolio-note-trigger-${placement === "desktop" ? "mobile" : "desktop"}`,
    );
    const target =
        preferred instanceof HTMLElement && preferred.getClientRects().length > 0
            ? preferred
            : other;
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
};

const ComposerOutcome = Schema.Literals(["closed", "failed"]);
type ComposerOutcome = typeof ComposerOutcome.Type;

/**
 * Shows the composer as a modal, locks page scroll, and reports every way the visitor closes it:
 * Escape, the backdrop, a downward swipe on the mobile drawer, or a forced close. A composer that
 * moved from the other placement focuses the field that had focus there, with its selection.
 */
export const ShowComposer = Mount.makeStream(
    "ShowComposer",
    { args: { placement: NotesPlacement, handover: Schema.NullOr(ComposerFocus) } },
    (dialog: HTMLDialogElement, { placement, handover }) =>
        Stream.callback<ComposerOutcome>((queue) =>
            Effect.acquireRelease(
                Effect.sync(() => {
                    const close = () => Queue.offerUnsafe(queue, "closed");
                    const cancel = (event: Event) => {
                        event.preventDefault();
                        close();
                    };
                    const backdrop = (event: MouseEvent) => {
                        if (event.target !== dialog) return;
                        const rect = dialog.getBoundingClientRect();
                        if (
                            event.clientX < rect.left ||
                            event.clientX > rect.right ||
                            event.clientY < rect.top ||
                            event.clientY > rect.bottom
                        )
                            close();
                    };
                    let drag: { id: number; y: number; startedAt: number } | null = null;
                    const handle = dialog.querySelector("[data-notes-drag-handle]");
                    const down = (event: PointerEvent) => {
                        if (window.matchMedia(WIDE_VIEWPORT).matches || event.button !== 0) return;
                        drag = {
                            id: event.pointerId,
                            y: event.clientY,
                            startedAt: event.timeStamp,
                        };
                        if (handle instanceof HTMLElement)
                            handle.setPointerCapture(event.pointerId);
                    };
                    const move = (event: PointerEvent) => {
                        if (drag?.id !== event.pointerId) return;
                        dialog.style.setProperty(
                            "--notes-drawer-offset",
                            `${Math.max(0, event.clientY - drag.y)}px`,
                        );
                    };
                    const up = (event: PointerEvent) => {
                        if (drag?.id !== event.pointerId) return;
                        const distance = event.clientY - drag.y;
                        const elapsed = Math.max(1, event.timeStamp - drag.startedAt);
                        drag = null;
                        dialog.style.removeProperty("--notes-drawer-offset");
                        if (distance > 80 || (distance > 24 && distance / elapsed > 0.5)) close();
                    };
                    const cancelled = () => {
                        drag = null;
                        dialog.style.removeProperty("--notes-drawer-offset");
                    };
                    dialog.addEventListener("cancel", cancel);
                    dialog.addEventListener("close", close);
                    dialog.addEventListener("click", backdrop);
                    if (handle instanceof HTMLElement) {
                        handle.addEventListener("pointerdown", down);
                        handle.addEventListener("pointermove", move);
                        handle.addEventListener("pointerup", up);
                        handle.addEventListener("pointercancel", cancelled);
                    }
                    lockScroll();
                    try {
                        if (!dialog.open) dialog.showModal();
                    } catch {
                        Queue.offerUnsafe(queue, "failed");
                    }
                    const field =
                        handover === null
                            ? null
                            : dialog.querySelector(`#${DIALOG_ID}-${handover.field}`);
                    if (
                        handover !== null &&
                        (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
                    ) {
                        field.focus({ preventScroll: true });
                        const end = field.value.length;
                        field.setSelectionRange(handover.start ?? end, handover.end ?? end);
                    }
                    return () => {
                        dialog.removeEventListener("cancel", cancel);
                        dialog.removeEventListener("close", close);
                        dialog.removeEventListener("click", backdrop);
                        if (handle instanceof HTMLElement) {
                            handle.removeEventListener("pointerdown", down);
                            handle.removeEventListener("pointermove", move);
                            handle.removeEventListener("pointerup", up);
                            handle.removeEventListener("pointercancel", cancelled);
                        }
                        if (dialog.open) dialog.close();
                        restoreTrigger(placement);
                        unlockScroll();
                    };
                }),
                (cleanup) => Effect.sync(cleanup),
            ),
        ),
);

export const MeasureNote = Mount.makeStream(
    "MeasureNote",
    { args: { id: Schema.String } },
    (element: HTMLElement) =>
        Stream.callback<number>((queue) =>
            Effect.acquireRelease(
                Effect.sync(() => {
                    const measure = () =>
                        Queue.offerUnsafe(queue, element.getBoundingClientRect().height);
                    measure();
                    const observer = new ResizeObserver(measure);
                    observer.observe(element);
                    return observer;
                }),
                (observer) => Effect.sync(() => observer.disconnect()),
            ),
        ),
);

const BUTTON =
    "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[transform,translate,opacity,color,background-color,border-color,box-shadow] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";
const GHOST =
    "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50";
const CAROUSEL = "size-11 rounded-xl lg:size-11 [&_svg:not([class*='size-'])]:size-4.5";
const FIELD =
    "group/field flex w-full gap-2 data-[invalid=true]:text-destructive flex-col *:w-full [&>.sr-only]:w-auto";
const LABEL =
    "flex items-center text-sm font-medium select-none group-data-[disabled=true]:pointer-events-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50 group/field-label peer/field-label w-fit gap-2 leading-snug group-data-[disabled=true]/field:opacity-50";
const INPUT =
    "h-11 w-full min-w-0 rounded-lg border border-transparent bg-muted px-3 py-1 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20";
const TEXTAREA =
    "flex min-h-16 w-full rounded-lg border border-transparent bg-muted p-3 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 h-33 resize-none";

type IconPaths = typeof PlusSignIcon;

const Icon = <M>(h: Html.H<M>, paths: IconPaths, inline: boolean) =>
    h.svg
        .attrs({
            viewBox: "0 0 24 24",
            width: "24",
            height: "24",
            fill: "none",
            "aria-hidden": "true",
            "data-icon": inline ? "inline-start" : undefined,
        })
        .children(
            ...paths.map(([, attributes]) =>
                h.path.attrs(
                    Object.fromEntries(
                        Object.entries(attributes)
                            .filter(([name]) => name !== "key")
                            .map(([name, value]) => [
                                name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`),
                                String(value),
                            ]),
                    ),
                ),
            ),
        );

const NotesDef = Html.component({
    name: "Notes",
    props: Schema.Struct({ placement: NotesPlacement }),
    model: Schema.Null,
    message: NotesMessage,
    reads: { provider: NotesProvider },
});

const Composer = NotesDef.fragment((h, state: NotesState, placement: NotesPlacement) => {
    const nameId = `${DIALOG_ID}-name`;
    const bodyId = `${DIALOG_ID}-body`;
    const countId = `${DIALOG_ID}-count`;
    const descriptionId = `${DIALOG_ID}-description`;
    const busy = state.submitState === "submitting";
    const body = normalizeNoteText(state.body);
    const invalid =
        body === null ||
        body.length > NOTE_BODY_MAX ||
        (normalizeNoteName(state.name)?.length ?? 0) > NOTE_NAME_MAX ||
        !state.verified;
    return h.dialog
        .id(DIALOG_ID)
        .class(
            "portfolio-notes-dialog bg-popover text-sm text-popover-foreground ring-1 ring-border outline-none px-4 sm:px-6",
        )
        .attrs({ "aria-labelledby": `${DIALOG_ID}-title`, "aria-describedby": descriptionId })
        .onMount(
            ShowComposer({ placement, handover: state.handover }).pipe(
                Mount.map((outcome) =>
                    outcome === "failed"
                        ? NotesMessage.FailedShowComposer({ placement })
                        : NotesMessage.RequestedCloseComposer({ placement }),
                ),
            ),
        )
        .children(
            h.div
                .class(
                    "portfolio-notes-drag-handle mx-auto mb-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/30",
                )
                .attrs({ "data-notes-drag-handle": "", "aria-hidden": "true" }),
            h.div.class("flex flex-col gap-2").children(
                h.div.class("flex min-h-11 items-center justify-between gap-3").children(
                    h.h2
                        .id(`${DIALOG_ID}-title`)
                        .class("font-heading text-xl leading-[1.3] font-semibold")
                        .children("Add a note"),
                    h.button
                        .attr("type", "button")
                        .class(`${BUTTON} ${GHOST} ${CAROUSEL}`)
                        .attr("aria-label", "Close note dialog")
                        .on("click", NotesMessage.RequestedCloseComposer({ placement }))
                        .children(Icon(h, Cancel01Icon, false)),
                ),
                h.p
                    .id(descriptionId)
                    .class(
                        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
                    )
                    .children(
                        state.enabled
                            ? "Your note will be public after approval. Please keep it kind."
                            : "Posting is not available yet.",
                    ),
            ),
            h.div.class("flex min-h-0 flex-col gap-4").children(
                h.form
                    .class("flex flex-col gap-4")
                    .on("submit", NotesMessage.SubmittedNoteForm())
                    .children(
                        h.div
                            .attr("data-slot", "field-group")
                            .class(
                                "group/field-group @container/field-group flex w-full flex-col gap-5 data-[slot=checkbox-group]:gap-3 *:data-[slot=field-group]:gap-4",
                            )
                            .children(
                                h.div
                                    .class(FIELD)
                                    .attrs({ role: "group", "data-slot": "field" })
                                    .children(
                                        h.label
                                            .attr("for", nameId)
                                            .class(LABEL)
                                            .children("Name (optional)"),
                                        h.input
                                            .id(nameId)
                                            .class(INPUT)
                                            .attrs({
                                                "data-slot": "input",
                                                autocomplete: "nickname",
                                                maxlength: String(NOTE_NAME_MAX),
                                            })
                                            .disabled(busy)
                                            .attr("placeholder", "How should your note be signed?")
                                            .value(state.name)
                                            .on("input", ({ value }) =>
                                                NotesMessage.UpdatedName({ value }),
                                            )
                                            .on(
                                                "focus",
                                                NotesMessage.FocusedComposerField({
                                                    field: "name",
                                                }),
                                            )
                                            .on(
                                                "blur",
                                                NotesMessage.BlurredComposerField({
                                                    field: "name",
                                                }),
                                            )
                                            .on(
                                                "selectionchange",
                                                ({ selectionStart, selectionEnd }) =>
                                                    NotesMessage.ChangedComposerSelection({
                                                        field: "name",
                                                        start: selectionStart,
                                                        end: selectionEnd,
                                                    }),
                                            ),
                                    ),
                                h.div
                                    .class(FIELD)
                                    .attrs({ role: "group", "data-slot": "field" })
                                    .children(
                                        h.div
                                            .class("flex items-center justify-between gap-3")
                                            .children(
                                                h.label
                                                    .attr("for", bodyId)
                                                    .class(LABEL)
                                                    .children("Your note"),
                                                h.span
                                                    .id(countId)
                                                    .class("text-sm text-muted-foreground")
                                                    .children(
                                                        `${state.body.length} / ${NOTE_BODY_MAX}`,
                                                    ),
                                            ),
                                        h.textarea
                                            .id(bodyId)
                                            .class(TEXTAREA)
                                            .attrs({
                                                "data-slot": "textarea",
                                                placeholder: "Leave a thought or say hello…",
                                                maxlength: String(NOTE_BODY_MAX),
                                            })
                                            .disabled(busy)
                                            .value(state.body)
                                            .on("input", ({ value }) =>
                                                NotesMessage.UpdatedBody({ value }),
                                            )
                                            .on(
                                                "focus",
                                                NotesMessage.FocusedComposerField({
                                                    field: "body",
                                                }),
                                            )
                                            .on(
                                                "blur",
                                                NotesMessage.BlurredComposerField({
                                                    field: "body",
                                                }),
                                            )
                                            .on(
                                                "selectionchange",
                                                ({ selectionStart, selectionEnd }) =>
                                                    NotesMessage.ChangedComposerSelection({
                                                        field: "body",
                                                        start: selectionStart,
                                                        end: selectionEnd,
                                                    }),
                                            )
                                            .attr(
                                                "aria-describedby",
                                                `${countId} ${descriptionId}`,
                                            ),
                                    ),
                            ),
                        state.enabled &&
                            h.div
                                .key(`challenge-${state.challengeGeneration}`)
                                .class("flex justify-center")
                                .onMount(
                                    RenderChallenge({
                                        siteKey: state.siteKey,
                                        generation: state.challengeGeneration,
                                    }).pipe(
                                        Mount.map(({ generation, token }) =>
                                            NotesMessage.ReceivedToken({ generation, token }),
                                        ),
                                    ),
                                ),
                        h.p
                            .attrs({ role: "status", "aria-live": "polite" })
                            .class("text-sm/5 text-muted-foreground")
                            .children(state.feedback),
                        h.div
                            .class("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")
                            .children(
                                h.button
                                    .attr("type", "submit")
                                    .class(
                                        `${BUTTON} bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground h-11 w-full gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2`,
                                    )
                                    .disabled(
                                        !state.enabled ||
                                            busy ||
                                            invalid ||
                                            state.submitState === "sent",
                                    )
                                    .attr("aria-describedby", descriptionId)
                                    .children(
                                        busy
                                            ? "Sending…"
                                            : state.submitState === "sent"
                                              ? "Sent for review."
                                              : "Post note",
                                    ),
                            ),
                    ),
            ),
        );
});

/** One placement of the notes card. Render it under `NotesProvider`, keyed by its placement. */
export const Notes = NotesDef.make({
    init: () => null,
    update: ($, message) => $.send(NotesProvider, message),
    view: (h) => {
        const { placement } = h.props;
        const state = h.reads.provider;
        const headingId = `portfolio-notes-${placement}-heading`;
        const { active } = state;
        const height = state.heights[placement];
        const carouselButton = (
            label: string,
            icon: IconPaths,
            message: typeof NotesMessage.Type,
        ) =>
            h.button
                .attr("type", "button")
                .class(`${BUTTON} ${GHOST} ${CAROUSEL}`)
                .disabled(state.count < 2)
                .attrs({
                    "aria-label": label,
                    title: state.count === 0 ? "No notes yet" : undefined,
                })
                .on("click", message)
                .children(Icon(h, icon, false));
        return h.div.class("h-full").children(
            h.div
                .attrs({
                    "data-slot": "card",
                    "data-size": "default",
                    "data-variant": "note",
                    "data-portfolio-section": "visitor-notes",
                    role: "region",
                    "aria-labelledby": headingId,
                })
                .class(
                    "group/card flex min-w-0 flex-col rounded-xl py-(--card-spacing) text-sm [--card-spacing:--spacing(5)] has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(4)] *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl bg-note text-note-foreground relative h-full min-h-52.25 gap-3 overflow-hidden",
                )
                .children(
                    h.span
                        .attr("aria-hidden", "true")
                        .class(
                            "pointer-events-none absolute top-0 right-0 size-5 bg-note-fold [clip-path:polygon(0_0,100%_100%,0_100%)]",
                        ),
                    h.div
                        .attr("data-slot", "card-header")
                        .class(
                            "group/card-header @container/card-header auto-rows-min items-start rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing) flex flex-1 flex-col gap-2",
                        )
                        .children(
                            h.div
                                .attr("data-slot", "card-title")
                                .class(
                                    "font-heading text-heading font-semibold group-data-[variant=note]/card:text-xl group-data-[variant=note]/card:leading-[1.3]",
                                )
                                .children(h.h2.id(headingId).children("Leave a little note.")),
                            active === null
                                ? h.div
                                      .attr("data-slot", "card-description")
                                      .class(
                                          "text-caption text-muted-foreground group-data-[variant=note]/card:text-sm/5 group-data-[variant=note]/card:text-note-muted-foreground",
                                      )
                                      .children(
                                          "A thought, a hello, or something kind.",
                                          state.localLoaded && h.br,
                                          state.localLoaded && "Be the first to leave one.",
                                      )
                                : h.div
                                      .class(
                                          "portfolio-notes-height relative w-full overflow-hidden",
                                      )
                                      .style({ height: height === null ? "auto" : `${height}px` })
                                      .attr("aria-live", "polite")
                                      .children(
                                          h.div
                                              .key(active.id)
                                              .class(
                                                  "portfolio-note-transition flex flex-col gap-2 will-change-transform",
                                              )
                                              .attr("data-direction", String(state.direction))
                                              .onMount(
                                                  MeasureNote({ id: active.id }).pipe(
                                                      Mount.map((measured) =>
                                                          NotesMessage.MeasuredNote({
                                                              placement,
                                                              id: active.id,
                                                              height: measured,
                                                          }),
                                                      ),
                                                  ),
                                              )
                                              .children(
                                                  h.p
                                                      .class(
                                                          "text-sm/5 whitespace-pre-line text-note-foreground",
                                                      )
                                                      .children(active.body),
                                                  h.p
                                                      .class("text-sm/5 text-note-muted-foreground")
                                                      .children(`— ${active.name ?? "Anonymous"}`),
                                              ),
                                      ),
                        ),
                    h.div
                        .attr("data-slot", "card-footer")
                        .class(
                            "flex items-center px-(--card-spacing) flex-wrap justify-between gap-2",
                        )
                        .children(
                            h.button
                                .id(`portfolio-note-trigger-${placement}`)
                                .attr("type", "button")
                                .class(
                                    `${BUTTON} ${GHOST} h-11 gap-2 px-1 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2`,
                                )
                                .attrs({
                                    "aria-haspopup": "dialog",
                                    "aria-expanded": `${state.composerPlacement === placement}`,
                                })
                                .on("click", NotesMessage.ClickedAddNote({ placement }))
                                .children(Icon(h, PlusSignIcon, true), "Add a note"),
                            h.div
                                .class("ml-auto flex gap-1")
                                .attrs({ role: "group", "aria-label": "Notes carousel" })
                                .children(
                                    carouselButton(
                                        "Previous note",
                                        ChevronLeftIcon,
                                        NotesMessage.ClickedPrevious(),
                                    ),
                                    carouselButton(
                                        "Next note",
                                        ChevronRightIcon,
                                        NotesMessage.ClickedNext(),
                                    ),
                                ),
                        ),
                ),
            state.composerPlacement === placement && Composer(h, state, placement),
        );
    },
});

export const styles = `
.portfolio-notes-dialog {
    position: fixed;
    inset: auto 0 0;
    width: 100%;
    max-width: none;
    max-height: 85dvh;
    margin: 0;
    border: 0;
    border-radius: var(--radius-xl) var(--radius-xl) 0 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding-top: 0.75rem;
    padding-bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
    transform: translateY(var(--notes-drawer-offset, 0px));
}
.portfolio-notes-dialog[open] { display: flex; flex-direction: column; gap: 0; animation: portfolio-notes-drawer-enter 300ms ease-out; }
.portfolio-notes-dialog::backdrop { background: rgb(0 0 0 / 0.5); }
.portfolio-notes-drag-handle { position: relative; touch-action: none; }
.portfolio-notes-drag-handle::before { content: ""; position: absolute; inset: -0.75rem -1rem; }
.portfolio-notes-height { transition: height 250ms ease-out; }
.portfolio-note-transition { animation: portfolio-note-enter 250ms ease-out both; }
.portfolio-note-transition[data-direction="-1"] { animation-name: portfolio-note-enter-previous; }
@keyframes portfolio-note-enter { from { opacity: 0; transform: translateX(20px); } to { opacity: 1; transform: translateX(0); } }
@keyframes portfolio-note-enter-previous { from { opacity: 0; transform: translateX(-20px); } to { opacity: 1; transform: translateX(0); } }
@keyframes portfolio-notes-drawer-enter { from { transform: translateY(calc(100% + 2px)); } to { transform: translateY(0); } }
@keyframes portfolio-notes-dialog-enter { from { opacity: 0; transform: translate(-50%, -50%) scale(0.95); } to { opacity: 1; transform: translate(-50%, -50%) scale(1); } }
@media (min-width: 64rem) {
    .portfolio-notes-dialog { inset: 50% auto auto 50%; width: calc(100% - 2rem); max-width: 24.375rem; max-height: calc(100dvh - 2rem); border-radius: var(--radius-xl); padding-top: 1.5rem; padding-bottom: 1.5rem; transform: translate(-50%, -50%); }
    .portfolio-notes-dialog[open] { gap: 1.25rem; animation: portfolio-notes-dialog-enter 100ms ease-out; }
    .portfolio-notes-drag-handle { display: none; }
}
@media (prefers-reduced-motion: reduce) {
    .portfolio-notes-dialog[open] { animation: none; }
    .portfolio-notes-height { transition: none; }
    .portfolio-note-transition, .portfolio-note-transition[data-direction="-1"] { animation: portfolio-note-fade 100ms ease-out both; }
}
@keyframes portfolio-note-fade { from { opacity: 0; } to { opacity: 1; } }
`;
