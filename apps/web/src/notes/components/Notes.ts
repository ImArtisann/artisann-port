import { Glyph, type IconGlyph } from "#components/Icon";
import { ChallengeGeneration, TurnstileSiteKey } from "#domain/Challenge";
import { normalizeNoteName, normalizeNoteText } from "@artisann-port/portfolio-domain/content";
import { NOTE_BODY_MAX, NOTE_NAME_MAX, TURNSTILE_ACTION } from "@artisann-port/presence/notes";
import { Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import {
    Cancel01Icon,
    ChevronLeftIcon,
    ChevronRightIcon,
    PlusSignIcon,
} from "@hugeicons-pro/core-solid-rounded";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import type * as Brand from "effect/Brand";
import { constVoid } from "effect/Function";
import {
    ComposerFocus,
    NotesPlacement,
    NotesProvider,
    NotesProviderRequests,
    type NotesProviderShared,
    WIDE_VIEWPORT,
} from "./NotesProvider.ts";

const DIALOG_ID = "portfolio-note-composer";

export const NotesProps = Schema.Struct({ placement: NotesPlacement });

export type NotesProps = typeof NotesProps.Type;

export const NotesMessage = UiSchema.TaggedEnum(NotesProviderRequests);

export type NotesMessage = typeof NotesMessage.Type;

/** The id Turnstile gives a rendered widget; only that widget's `remove` takes it. */
type TurnstileWidgetId = Brand.Branded<string, "TurnstileWidgetId">;

interface TurnstileApi {
    render: (
        container: HTMLElement,
        options: {
            sitekey: TurnstileSiteKey;
            action: string;
            callback: (token: string) => void;
            "expired-callback": () => void;
            "error-callback": () => void;
        },
    ) => TurnstileWidgetId;
    remove: (widgetId: TurnstileWidgetId) => void;
    ready: (callback: () => void) => void;
}

const turnstileApi = (): Option.Option<TurnstileApi> => {
    const scope: object = globalThis;

    if (!("turnstile" in scope)) return Option.none();

    return Option.map(
        Option.fromNullishOr(scope.turnstile),
        // SAFETY: Cloudflare's explicit-render script installs `turnstile` with this contract.
        (api) => api as TurnstileApi,
    );
};

/** Renders the Turnstile challenge of one composer generation and reports its token's life. */
export const RenderChallenge = Mount.makeStream(
    "RenderChallenge",
    { args: { siteKey: TurnstileSiteKey, generation: ChallengeGeneration } },
    (element: HTMLElement, { siteKey, generation }) =>
        Stream.callback<NotesMessage>((queue) =>
            Effect.acquireRelease(
                Effect.gen(function* () {
                    const runSync = Effect.runSyncWith(yield* Effect.context<never>());
                    let active = true;
                    let widgetId = Option.none<TurnstileWidgetId>();
                    let timer = 0;

                    /**
                     * Runs one call into Turnstile's script, which can throw outside Effect; a
                     * throw is logged, then `recover` runs.
                     */
                    const callTurnstile = (
                        call: "render" | "ready" | "remove",
                        run: () => void,
                        recover: () => void,
                    ) =>
                        runSync(
                            Effect.try(run).pipe(
                                Effect.catch((error) =>
                                    Effect.logWarning("A Turnstile call failed", {
                                        call,
                                        error: error._tag,
                                    }).pipe(Effect.andThen(Effect.sync(recover))),
                                ),
                            ),
                        );

                    const emit = (token: string) => {
                        if (active)
                            Queue.offerUnsafe(
                                queue,
                                NotesMessage.ReceivedToken({ generation, token }),
                            );
                    };

                    const voidToken = () => {
                        if (active)
                            Queue.offerUnsafe(queue, NotesMessage.VoidedToken({ generation }));
                    };

                    const render = () => {
                        if (!active || Option.isSome(widgetId)) return;
                        const api = turnstileApi();

                        if (Option.isNone(api)) return;

                        // After a failed render, the next tick renders again.
                        callTurnstile(
                            "render",
                            () => {
                                widgetId = Option.some(
                                    api.value.render(element, {
                                        sitekey: siteKey,
                                        action: TURNSTILE_ACTION,
                                        callback: emit,
                                        "expired-callback": voidToken,
                                        "error-callback": voidToken,
                                    }),
                                );
                            },
                            voidToken,
                        );
                    };

                    const tick = () => {
                        if (!active || Option.isSome(widgetId)) return;
                        const api = turnstileApi();

                        if (Option.isSome(api))
                            callTurnstile("ready", () => api.value.ready(render), render);

                        if (active && Option.isNone(widgetId)) timer = window.setTimeout(tick, 100);
                    };

                    tick();

                    return () => {
                        active = false;
                        window.clearTimeout(timer);
                        const api = turnstileApi();

                        // A third-party teardown failure must not keep the modal open.
                        if (Option.isSome(widgetId) && Option.isSome(api)) {
                            const id = widgetId.value;

                            callTurnstile("remove", () => api.value.remove(id), constVoid);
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

const isElement = (target: EventTarget): target is Element =>
    "nodeType" in target && target.nodeType === Node.ELEMENT_NODE;

/** Cancels a page scroll by touch, unless the touch is inside an element that scrolls. */
const preventPageTouchMove = (event: TouchEvent): void => {
    const insideScroller = event.composedPath().some((target) => {
        if (!isElement(target) || target === document.documentElement) return false;
        const { overflowY } = window.getComputedStyle(target);

        return (
            (overflowY === "auto" || overflowY === "scroll") &&
            target.scrollHeight > target.clientHeight
        );
    });

    if (!insideScroller) event.preventDefault();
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

    const target = preferred !== null && preferred.getClientRects().length > 0 ? preferred : other;
    target?.focus({ preventScroll: true });
};

interface Drag {
    readonly id: number;
    readonly y: number;
    readonly startedAt: number;
}

/**
 * Locks page scroll while the composer is open and reports the dismissals the host doesn't see:
 * a press on the backdrop and a downward swipe on the mobile drawer. A composer that moved from
 * the other placement focuses the field that had focus there, with its selection. When the
 * composer goes, focus returns to the trigger of the placement that is visible.
 */
export const PresentComposer = Mount.makeStream(
    "PresentComposer",
    { args: { placement: NotesPlacement, handover: Schema.NullOr(ComposerFocus) } },
    (dialog: HTMLDialogElement, { placement, handover }) =>
        Stream.callback<void>((queue) =>
            Effect.acquireRelease(
                Effect.sync(() => {
                    const close = () => Queue.offerUnsafe(queue, undefined);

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

                    let drag = Option.none<Drag>();

                    const dragOf = (event: PointerEvent) =>
                        Option.filter(drag, ({ id }) => id === event.pointerId);

                    const handle = dialog.querySelector("[data-notes-drag-handle]");

                    const down = (event: PointerEvent) => {
                        if (
                            handle === null ||
                            !event.composedPath().includes(handle) ||
                            window.matchMedia(WIDE_VIEWPORT).matches ||
                            event.button !== 0
                        )
                            return;
                        drag = Option.some({
                            id: event.pointerId,
                            y: event.clientY,
                            startedAt: event.timeStamp,
                        });
                        handle.setPointerCapture(event.pointerId);
                    };

                    const move = (event: PointerEvent) => {
                        const current = dragOf(event);

                        if (Option.isNone(current)) return;
                        dialog.style.setProperty(
                            "--notes-drawer-offset",
                            `${Math.max(0, event.clientY - current.value.y)}px`,
                        );
                    };

                    const up = (event: PointerEvent) => {
                        const current = dragOf(event);

                        if (Option.isNone(current)) return;
                        const distance = event.clientY - current.value.y;
                        const elapsed = Math.max(1, event.timeStamp - current.value.startedAt);
                        drag = Option.none();
                        dialog.style.removeProperty("--notes-drawer-offset");

                        if (distance > 80 || (distance > 24 && distance / elapsed > 0.5)) close();
                    };

                    const cancelled = (event: PointerEvent) => {
                        if (Option.isNone(dragOf(event))) return;
                        drag = Option.none();
                        dialog.style.removeProperty("--notes-drawer-offset");
                    };

                    dialog.addEventListener("click", backdrop);
                    dialog.addEventListener("pointerdown", down);
                    dialog.addEventListener("pointermove", move);
                    dialog.addEventListener("pointerup", up);
                    dialog.addEventListener("pointercancel", cancelled);
                    lockScroll();

                    if (handover !== null) {
                        const id = `${DIALOG_ID}-${handover.field}`;

                        const field =
                            handover.field === "name"
                                ? dialog.getElementsByTagName("input").namedItem(id)
                                : dialog.getElementsByTagName("textarea").namedItem(id);

                        if (field !== null) {
                            field.focus({ preventScroll: true });
                            const end = field.value.length;
                            field.setSelectionRange(handover.start ?? end, handover.end ?? end);
                        }
                    }

                    return () => {
                        dialog.removeEventListener("click", backdrop);
                        dialog.removeEventListener("pointerdown", down);
                        dialog.removeEventListener("pointermove", move);
                        dialog.removeEventListener("pointerup", up);
                        dialog.removeEventListener("pointercancel", cancelled);
                        unlockScroll();
                        // The host closes the dialog as it removes it, before or after this
                        // cleanup, and the browser then returns focus to where it was when the
                        // dialog opened. The trigger must take focus after that.
                        queueMicrotask(() => restoreTrigger(placement));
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

const Icon = <M>(h: Html.H<M>, glyph: IconGlyph, inline: boolean) =>
    Glyph(h, glyph).attrs({
        viewBox: "0 0 24 24",
        width: "24",
        height: "24",
        fill: "none",
        "aria-hidden": "true",
        "data-icon": inline ? "inline-start" : undefined,
    });

const NotesDef = Html.component({
    name: "Notes",
    props: NotesProps,
    model: Schema.Null,
    message: NotesMessage,
    reads: { provider: NotesProvider },
});

const Composer = NotesDef.fragment((h, state: NotesProviderShared, placement: NotesPlacement) => {
    const nameId = `${DIALOG_ID}-name`;
    const bodyId = `${DIALOG_ID}-body`;
    const countId = `${DIALOG_ID}-count`;
    const descriptionId = `${DIALOG_ID}-description`;
    const busy = state.submitState === "submitting";

    const invalid =
        !Option.exists(normalizeNoteText(state.body), (body) => body.length <= NOTE_BODY_MAX) ||
        Option.exists(normalizeNoteName(state.name), (name) => name.length > NOTE_NAME_MAX) ||
        !state.verified;

    return (
        h.dialog
            .id(DIALOG_ID)
            .class(
                "portfolio-notes-dialog bg-popover text-sm text-popover-foreground ring-1 ring-border outline-none px-4 sm:px-6",
            )
            .attrs({ "aria-labelledby": `${DIALOG_ID}-title`, "aria-describedby": descriptionId })
            .modal(true)
            // The host cancels Escape's `cancel` and reports it; `close` is a close the browser forced.
            .on("cancel", NotesMessage.RequestedCloseComposer({ placement }))
            .on("close", NotesMessage.RequestedCloseComposer({ placement }))
            .onMount(
                PresentComposer({ placement, handover: state.handover }).pipe(
                    Mount.map(() => NotesMessage.RequestedCloseComposer({ placement })),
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
                                                .attr(
                                                    "placeholder",
                                                    "How should your note be signed?",
                                                )
                                                .value(state.name)
                                                .on("input", ({ value }) =>
                                                    NotesMessage.UpdatedName({ value }),
                                                )
                                                .on("focus", NotesMessage.FocusedNameField())
                                                .on("blur", NotesMessage.BlurredNameField())
                                                .on(
                                                    "selectionchange",
                                                    ({ selectionStart, selectionEnd }) =>
                                                        NotesMessage.ChangedNameFieldSelection({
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
                                                .on("focus", NotesMessage.FocusedBodyField())
                                                .on("blur", NotesMessage.BlurredBodyField())
                                                .on(
                                                    "selectionchange",
                                                    ({ selectionStart, selectionEnd }) =>
                                                        NotesMessage.ChangedBodyFieldSelection({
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
                                        }),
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
            )
    );
});

const CarouselButton = NotesDef.fragment(
    (h, count: number, label: string, icon: IconGlyph, message: NotesMessage) =>
        h.button
            .attr("type", "button")
            .class(`${BUTTON} ${GHOST} ${CAROUSEL}`)
            .disabled(count < 2)
            .attrs({ "aria-label": label, title: count === 0 ? "No notes yet" : undefined })
            .on("click", message)
            .children(Icon(h, icon, false)),
);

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
                                    CarouselButton(
                                        h,
                                        state.count,
                                        "Previous note",
                                        ChevronLeftIcon,
                                        NotesMessage.ClickedPrevious(),
                                    ),
                                    CarouselButton(
                                        h,
                                        state.count,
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
