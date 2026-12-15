import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { CurrentPortfolioActor } from "@artisann-port/portfolio-domain/portfolio-actor.context";
import { SiteContentAggregate } from "@artisann-port/portfolio-domain/content/site-content.aggregate";
import { SITE_CONTENT_ID } from "@artisann-port/portfolio-domain/content/site-content.id";
import { PublishedContent } from "@artisann-port/portfolio-domain/content/published-content.view";
import { ReplaceContent } from "@artisann-port/portfolio-domain/content/replace-content.command";
import { ApproveNote } from "@artisann-port/portfolio-domain/content/approve-note.command";
import { ReviewFinal } from "@artisann-port/portfolio-domain/content/review-final.rejection";
import { DeleteNote } from "@artisann-port/portfolio-domain/content/delete-note.command";
import { NoteReview } from "@artisann-port/portfolio-domain/notes/note-review.aggregate";
import { ConfirmNoteReviewQueued } from "@artisann-port/portfolio-domain/notes/confirm-note-review-queued.command";
import { ClaimNoteApproval } from "@artisann-port/portfolio-domain/notes/claim-note-approval.command";
import { SettleNoteApproval } from "@artisann-port/portfolio-domain/notes/settle-note-approval.command";
import { RecordNoteRejection } from "@artisann-port/portfolio-domain/notes/record-note-rejection.command";
import { RecordNoteDeletion } from "@artisann-port/portfolio-domain/notes/record-note-deletion.command";
import { ApiUnavailable, ContentWriteError } from "./api-errors.ts";
import {
    CONTENT_WRITER_BODY_BYTES_MAX,
    ContentWriterAction,
    ContentWriterErrorKind,
    ContentWriterResult,
    ContentWriterState,
} from "./content-writer.ts";
import type { ContentMigrationSource } from "./content-migration-source.ts";
import type { PresenceKvBinding } from "./store.ts";

export class CmsBindings extends Context.Service<
    CmsBindings,
    {
        readonly snapshots: PresenceKvBinding;
        readonly writer: ContentMigrationSource;
    }
>()("Cms.Bindings") {}

/**
 * A decided action: a published change is answered once the public view has caught up
 * with its revision; a recorded rejection is never published.
 */
type Decided = Data.TaggedEnum<{
    Published: {
        readonly outcome: ContentWriterResult["outcome"];
        readonly revision: number;
    };
    Recorded: { readonly outcome: ContentWriterResult["outcome"] };
}>;

const Decided = Data.taggedEnum<Decided>();

/** The answer for a note whose review decision was already final. */
const FINAL_DECISION: Readonly<Record<ReviewFinal["decision"], (revision: number) => Decided>> = {
    approved: (revision) => Decided.Published({ outcome: "already-approved", revision }),
    rejected: () => Decided.Recorded({ outcome: "already-rejected" }),
    deleted: (revision) => Decided.Published({ outcome: "not-found", revision }),
};

const PrivateResult = Schema.Union([
    ContentWriterResult,
    Schema.Struct({ error: ContentWriterErrorKind }),
]);

export const ContentCommandId = Schema.NonEmptyString.check(Schema.isMaxLength(128)).pipe(
    Schema.brand("Presence.ContentCommandId"),
);

export type ContentCommandId = typeof ContentCommandId.Type;

export class CmsContentService extends Context.Service<
    CmsContentService,
    {
        readonly get: Effect.Effect<SiteContent, ApiUnavailable>;
        readonly readState: Effect.Effect<ContentWriterState, ApiUnavailable>;
        readonly apply: (
            action: ContentWriterAction,
            commandId: ContentCommandId,
        ) => Effect.Effect<ContentWriterResult, ContentWriteError | ApiUnavailable>;
        readonly recordReview: (id: string) => Effect.Effect<void, ApiUnavailable>;
        /** Whether a review message for this note was already delivered and recorded. */
        readonly reviewQueued: (id: string) => Effect.Effect<boolean, ApiUnavailable>;
    }
>()("Cms.ContentService", {
    make: Effect.gen(function* () {
        const bindings = yield* CmsBindings;
        const content = yield* SiteContentAggregate;
        const published = yield* PublishedContent;
        const reviews = yield* NoteReview;
        const ref = SiteContentAggregate.ref(SITE_CONTENT_ID);
        const unavailable = () => new ApiUnavailable({ operation: "content" });

        const readState = Effect.gen(function* () {
            const state = yield* content.get(SITE_CONTENT_ID);

            if (state.active)
                return {
                    content: state.content,
                    revision: state.revision,
                    publishedRevision: state.publishedRevision,
                };

            return yield* Effect.tryPromise({
                try: () => bindings.writer.getState(),
                catch: unavailable,
            }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(ContentWriterState)),
                Effect.mapError(unavailable),
                Effect.timeoutOrElse({
                    duration: "10 seconds",
                    orElse: () => Effect.fail(unavailable()),
                }),
            );
        }).pipe(
            Effect.catchDefect(() => Effect.fail(unavailable())),
            Effect.withSpan("Cms.readState"),
        );

        const get = readState.pipe(
            Effect.flatMap((state) =>
                state.publishedRevision < state.revision
                    ? Effect.fail(unavailable())
                    : Effect.succeed(state.content),
            ),
            Effect.withSpan("Cms.get"),
        );

        const afterPublication = Effect.fn("Cms.afterPublication")(function* (
            outcome: ContentWriterResult["outcome"],
            minimum: number,
        ) {
            const ready = yield* published.watch(ref).pipe(
                Stream.filter(Option.isSome),
                Stream.filter(
                    (snapshot) => snapshot.value !== null && snapshot.value.revision >= minimum,
                ),
                Stream.runHead,
                Effect.timeoutOrElse({
                    duration: "10 seconds",
                    orElse: () => Effect.fail(unavailable()),
                }),
            );

            if (Option.isNone(ready)) return yield* unavailable();
            const state = yield* readState;

            if (state.publishedRevision < state.revision) return yield* unavailable();

            return { outcome, state } satisfies ContentWriterResult;
        });

        const apply = Effect.fn("Cms.apply")(
            function* (action: ContentWriterAction, commandId: ContentCommandId) {
                const value = yield* Schema.decodeEffect(ContentWriterAction)(action).pipe(
                    Effect.tapError((error) => Effect.logWarning("Cms.apply failed", error._tag)),
                    Effect.mapError(() => new ContentWriteError({ kind: "validation" })),
                );

                const document = yield* Schema.encodeEffect(
                    Schema.fromJsonString(ContentWriterAction),
                )(value).pipe(
                    Effect.tapError((error) => Effect.logWarning("Cms.apply failed", error._tag)),
                    Effect.mapError(() => new ContentWriteError({ kind: "validation" })),
                );

                if (new TextEncoder().encode(document).byteLength > CONTENT_WRITER_BODY_BYTES_MAX)
                    return yield* new ContentWriteError({ kind: "capacity" });
                const state = yield* content.get(SITE_CONTENT_ID);

                if (!state.active) {
                    const result = yield* Effect.tryPromise({
                        try: () => bindings.writer.apply(value),
                        catch: unavailable,
                    }).pipe(
                        Effect.flatMap(Schema.decodeUnknownEffect(PrivateResult)),
                        Effect.mapError(unavailable),
                        Effect.timeoutOrElse({
                            duration: "12 seconds",
                            orElse: () => Effect.fail(unavailable()),
                        }),
                    );

                    if ("error" in result)
                        return yield* new ContentWriteError({ kind: result.error });

                    return result;
                }

                const owner = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
                    effect.pipe(Effect.provideService(CurrentPortfolioActor, "owner"));

                const final = (rejection: ReviewFinal) =>
                    content
                        .get(SITE_CONTENT_ID)
                        .pipe(
                            Effect.map((current) =>
                                FINAL_DECISION[rejection.decision](current.revision),
                            ),
                        );

                /** The current revision while the note is not published; none once it is. */
                const unpublishedRevision = (id: string) =>
                    content
                        .get(SITE_CONTENT_ID)
                        .pipe(
                            Effect.map((current) =>
                                current.content.notes.some((note) => note.id === id)
                                    ? Option.none<number>()
                                    : Option.some(current.revision),
                            ),
                        );

                // Each note's NoteReview decides finality first; SiteContent then owns the notes.
                const result = yield* ContentWriterAction.match(value, {
                    replace: (action) =>
                        owner(
                            content.send(
                                new ReplaceContent({
                                    revision: action.revision,
                                    content: action.content,
                                }),
                                { commandId },
                            ),
                        ).pipe(
                            Effect.map((receipt) =>
                                Decided.Published({
                                    outcome: "updated",
                                    revision: receipt.reply.revision,
                                }),
                            ),
                        ),
                    approve: (action) =>
                        Effect.gen(function* () {
                            const settle = (decision: "confirm" | "release") => {
                                const approved = decision === "confirm";

                                return owner(
                                    reviews.send(
                                        new SettleNoteApproval({ reviewId: action.id, approved }),
                                        {
                                            commandId: `${commandId}:settle:${approved}`,
                                        },
                                    ),
                                );
                            };

                            const refused = yield* owner(
                                reviews.send(new ClaimNoteApproval({ reviewId: action.id }), {
                                    commandId: `${commandId}:claim`,
                                }),
                            ).pipe(
                                Effect.as(Option.none<Decided>()),
                                Effect.catchTag("ReviewFinal", (rejection) =>
                                    Effect.asSome(final(rejection)),
                                ),
                            );

                            if (Option.isSome(refused)) return refused.value;

                            return yield* owner(
                                content.send(
                                    new ApproveNote({
                                        id: action.id,
                                        name: action.name,
                                        body: action.body,
                                        submittedAt: action.submittedAt,
                                    }),
                                    { commandId },
                                ),
                            ).pipe(
                                Effect.map((receipt) =>
                                    Decided.Published({
                                        outcome: "approved",
                                        revision: receipt.reply.revision,
                                    }),
                                ),
                                Effect.catchTag("ReviewFinal", final),
                                Effect.tap(() => settle("confirm")),
                                // A refused approval releases its claim unless the note is published.
                                Effect.tapErrorTag("NoteReviewPayloadChanged", () =>
                                    settle("confirm"),
                                ),
                                Effect.tapErrorTag("NotesCapacityReached", () => settle("release")),
                            );
                        }),
                    reject: (action) =>
                        Effect.gen(function* () {
                            const unpublished = yield* unpublishedRevision(action.id);

                            if (Option.isNone(unpublished))
                                return yield* final(
                                    new ReviewFinal({ id: action.id, decision: "approved" }),
                                );

                            return yield* owner(
                                reviews.send(new RecordNoteRejection({ reviewId: action.id }), {
                                    commandId,
                                }),
                            ).pipe(
                                Effect.as(Decided.Recorded({ outcome: "rejected" })),
                                Effect.catchTag("ReviewFinal", final),
                            );
                        }),
                    delete: (action) =>
                        Effect.gen(function* () {
                            if (Option.isSome(yield* unpublishedRevision(action.id)))
                                return yield* final(
                                    new ReviewFinal({ id: action.id, decision: "deleted" }),
                                );
                            // Final before removal: a crash in between leaves a retryable deletion.
                            yield* owner(
                                reviews.send(new RecordNoteDeletion({ reviewId: action.id }), {
                                    commandId: `${commandId}:final`,
                                }),
                            );

                            return yield* owner(
                                content.send(new DeleteNote({ id: action.id }), {
                                    commandId,
                                }),
                            ).pipe(
                                Effect.map((receipt) =>
                                    Decided.Published({
                                        outcome: "deleted",
                                        revision: receipt.reply.revision,
                                    }),
                                ),
                                Effect.catchTag("ReviewFinal", final),
                            );
                        }),
                }).pipe(
                    Effect.mapError((error) =>
                        Match.value(error).pipe(
                            Match.tag(
                                "ContentRevisionConflict",
                                () => new ContentWriteError({ kind: "conflict" }),
                            ),
                            Match.tag(
                                "ModeratedNotesImmutable",
                                "NoteReviewPayloadChanged",
                                () => new ContentWriteError({ kind: "validation" }),
                            ),
                            Match.tag(
                                "NotesCapacityReached",
                                () => new ContentWriteError({ kind: "capacity" }),
                            ),
                            Match.orElse(() => unavailable()),
                        ),
                    ),
                );

                return yield* Decided.$match(result, {
                    Published: ({ outcome, revision }) => afterPublication(outcome, revision),
                    Recorded: ({ outcome }) =>
                        readState.pipe(
                            Effect.map(
                                (state) => ({ outcome, state }) satisfies ContentWriterResult,
                            ),
                        ),
                });
            },
            Effect.catchDefect(() => Effect.fail(unavailable())),
        );

        const recordReview = Effect.fn("Cms.recordReview")(
            function* (id: string) {
                yield* reviews
                    .send(new ConfirmNoteReviewQueued({ reviewId: id }), {
                        commandId: `review:${id}:queued`,
                    })
                    .pipe(
                        Effect.provideService(CurrentPortfolioActor, "notes"),
                        Effect.mapError(unavailable),
                        Effect.timeoutOrElse({
                            duration: "10 seconds",
                            orElse: () => Effect.fail(unavailable()),
                        }),
                    );
            },
            Effect.catchDefect(() => Effect.fail(unavailable())),
        );

        const reviewQueued = Effect.fn("Cms.reviewQueued")(
            function* (id: string) {
                return (yield* reviews.get(id).pipe(Effect.mapError(unavailable))).queued;
            },
            Effect.timeoutOrElse({
                duration: "10 seconds",
                orElse: () => Effect.fail(unavailable()),
            }),
            Effect.catchDefect(() => Effect.fail(unavailable())),
        );

        return { get, readState, apply, recordReview, reviewQueued };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

export const CmsContentLive = CmsContentService.layer;
