import * as Domain from "@alchemy.run/domain";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { MAX_NOTES, NoteBody, NoteName, SiteContent } from "../content.ts";
import { requirePortfolioActor } from "../portfolio-authority.middleware.ts";
import { SiteContentId } from "./site-content.id.ts";
import {
    ContentState,
    ContentSnapshot,
    INITIAL_CONTENT_STATE,
    SourcePosition,
    type Revision,
} from "./content-state.ts";
import { ContentInactive } from "./content-inactive.rejection.ts";
import { ReviewFinal } from "./review-final.rejection.ts";
import {
    ReplaceContent,
    SiteContentReplaced,
    ContentRevisionConflict,
    ModeratedNotesImmutable,
} from "./replace-content.command.ts";
import {
    ApproveNote,
    VisitorNoteApproved,
    NoteReviewPayloadChanged,
    NotesCapacityReached,
} from "./approve-note.command.ts";
import { DeleteNote, VisitorNoteDeleted } from "./delete-note.command.ts";
import {
    ImportContent,
    LegacyContentImported,
    ContentImportConflict,
    type ContentImportConflictReason,
} from "./import-content.command.ts";
import {
    LegacyDecisionsImported,
    RecordDecisionImport,
    type DecisionImportProgress,
} from "./import-decisions.command.ts";
import { ActivateContent, ContentAuthorityActivated } from "./activate-content.command.ts";
import { ConfirmContentPublication, ContentPublished } from "./confirm-publication.command.ts";

const sameNotes = Schema.toEquivalence(SiteContent.fields.notes);

const sameContent = Schema.toEquivalence(SiteContent);

const sameSnapshot = Schema.toEquivalence(ContentSnapshot);

const samePosition = Schema.toEquivalence(SourcePosition);

/** A review payload that changed after approval started must not publish as approved. */
const samePayload = Schema.toEquivalence(Schema.Struct({ name: NoteName, body: NoteBody }));

/** The revision and strictly increasing `updatedAt` of the change that follows `state`. */
function nextChange(state: ContentState, now: DateTime.Utc) {
    const next = Math.max(
        DateTime.toEpochMillis(now),
        Option.match(Option.fromNullOr(state.content.updatedAt), {
            onNone: () => 0,
            onSome: (at) => Date.parse(at) + 1,
        }),
    );

    return {
        revision: state.revision + 1,
        updatedAt: DateTime.formatIso(DateTime.makeUnsafe(next)),
    };
}

/** The last imported source record, or none before the first import. */
function importedPosition(state: ContentState): Option.Option<SourcePosition> {
    return Option.map(Option.fromNullOr(state.sourceEpoch), (epoch) => ({
        epoch,
        sequence: state.sourceSequence,
    }));
}

/** Pages advance in key order, so a retried earlier page must not move the cursor back. */
function isStaleDecisionPage(state: ContentState, page: DecisionImportProgress): boolean {
    if (state.decisionsImported) return true;

    if (page.complete) return false;

    return Option.exists(
        Option.all([Option.fromNullOr(page.cursor), Option.fromNullOr(state.decisionCursor)]),
        ([cursor, imported]) => cursor <= imported,
    );
}

function importConflict(
    state: ContentState,
    reason: ContentImportConflictReason,
    actualSequence: Revision,
): ContentImportConflict {
    return new ContentImportConflict({
        reason,
        expectedSequence: state.sourceSequence,
        actualSequence,
    });
}

export class SiteContentAggregate extends Domain.Aggregate("SiteContent", {
    id: SiteContentId,
    state: ContentState,
    initial: INITIAL_CONTENT_STATE,
    commands: [
        ReplaceContent,
        ApproveNote,
        DeleteNote,
        ImportContent,
        RecordDecisionImport,
        ActivateContent,
        ConfirmContentPublication,
    ],
    decide: {
        ReplaceContent: Effect.fn("Portfolio.ReplaceContent")(function* (state, command, context) {
            yield* requirePortfolioActor("owner");

            if (!state.active) return yield* new ContentInactive();

            if (command.revision !== state.revision) {
                return yield* new ContentRevisionConflict({
                    expected: command.revision,
                    actual: state.revision,
                });
            }

            if (!sameNotes(command.content.notes, state.content.notes))
                return yield* new ModeratedNotesImmutable();

            const change = nextChange(state, context.now);

            return [
                new SiteContentReplaced({
                    content: { ...command.content, updatedAt: change.updatedAt },
                    revision: change.revision,
                }),
            ];
        }),
        ApproveNote: Effect.fn("Portfolio.ApproveNote")(function* (state, command, context) {
            yield* requirePortfolioActor("owner");

            if (!state.active) return yield* new ContentInactive();
            // Rejection and deletion finality is decided first by the note's NoteReview.
            const existing = Arr.findFirst(state.content.notes, (note) => note.id === command.id);

            if (Option.isSome(existing)) {
                if (!samePayload(existing.value, command))
                    return yield* new NoteReviewPayloadChanged({ id: command.id });

                return yield* new ReviewFinal({ id: command.id, decision: "approved" });
            }

            if (state.content.notes.length >= MAX_NOTES)
                return yield* new NotesCapacityReached({ maximum: MAX_NOTES });

            return [
                new VisitorNoteApproved({
                    note: {
                        id: command.id,
                        name: command.name,
                        body: command.body,
                        submittedAt: command.submittedAt,
                        approvedAt: DateTime.formatIso(context.now),
                    },
                    ...nextChange(state, context.now),
                }),
            ];
        }),
        DeleteNote: Effect.fn("Portfolio.DeleteNote")(function* (state, command, context) {
            yield* requirePortfolioActor("owner");

            if (!state.active) return yield* new ContentInactive();

            if (!state.content.notes.some((note) => note.id === command.id))
                return yield* new ReviewFinal({ id: command.id, decision: "deleted" });

            return [new VisitorNoteDeleted({ id: command.id, ...nextChange(state, context.now) })];
        }),
        ImportContent: Effect.fn("Portfolio.ImportContent")(function* (state, command) {
            yield* requirePortfolioActor("migration");

            if (state.active) return yield* importConflict(state, "active", command.sequence);
            const imported = importedPosition(state);

            if (Option.isSome(imported)) {
                if (imported.value.epoch !== command.epoch)
                    return yield* importConflict(state, "epoch", command.sequence);

                if (command.sequence < imported.value.sequence)
                    return yield* importConflict(state, "sequence", command.sequence);

                if (samePosition(imported.value, command)) {
                    if (!sameSnapshot(state, command.snapshot))
                        return yield* importConflict(state, "snapshot", command.sequence);

                    return [];
                }
            }

            return [
                new LegacyContentImported({
                    snapshot: command.snapshot,
                    epoch: command.epoch,
                    sequence: command.sequence,
                }),
            ];
        }),
        RecordDecisionImport: Effect.fn("Portfolio.RecordDecisionImport")(
            function* (state, command) {
                yield* requirePortfolioActor("migration");

                if (state.active)
                    return yield* importConflict(state, "active", state.sourceSequence);

                if (state.sourceEpoch !== command.epoch)
                    return yield* importConflict(state, "epoch", state.sourceSequence);

                if (isStaleDecisionPage(state, command)) return [];

                return [
                    new LegacyDecisionsImported({
                        epoch: command.epoch,
                        cursor: command.cursor,
                        complete: command.complete,
                    }),
                ];
            },
        ),
        ActivateContent: Effect.fn("Portfolio.ActivateContent")(function* (state, command) {
            yield* requirePortfolioActor("migration");

            if (
                !Option.exists(importedPosition(state), (imported) =>
                    samePosition(imported, command),
                )
            )
                return yield* importConflict(state, "sequence", command.sequence);

            // Activating without every final decision would let a stale review reapprove.
            if (!state.decisionsImported)
                return yield* importConflict(state, "decisions", command.sequence);

            return state.active
                ? []
                : [
                      new ContentAuthorityActivated({
                          epoch: command.epoch,
                          sequence: command.sequence,
                      }),
                  ];
        }),
        ConfirmContentPublication: Effect.fn("Portfolio.ConfirmContentPublication")(
            function* (state, command) {
                yield* requirePortfolioActor("publisher");

                if (
                    !state.active ||
                    command.revision !== state.revision ||
                    state.publishedRevision >= command.revision ||
                    !sameContent(state.content, command.content)
                )
                    return [];

                return [
                    new ContentPublished({ content: command.content, revision: command.revision }),
                ];
            },
        ),
    },
    evolve: {
        SiteContentReplaced: (state, event) => ({
            ...state,
            content: event.content,
            revision: event.revision,
        }),
        VisitorNoteApproved: (state, event) => ({
            ...state,
            content: {
                ...state.content,
                notes: [...state.content.notes, event.note],
                updatedAt: event.updatedAt,
            },
            revision: event.revision,
        }),
        VisitorNoteDeleted: (state, event) => ({
            ...state,
            content: {
                ...state.content,
                notes: state.content.notes.filter((note) => note.id !== event.id),
                updatedAt: event.updatedAt,
            },
            revision: event.revision,
        }),
        LegacyContentImported: (state, event) => ({
            ...state,
            ...event.snapshot,
            sourceEpoch: event.epoch,
            sourceSequence: event.sequence,
        }),
        LegacyDecisionsImported: (state, event) => ({
            ...state,
            decisionCursor: event.cursor,
            decisionsImported: event.complete,
        }),
        ContentAuthorityActivated: (state) => ({ ...state, active: true, publishedRevision: 0 }),
        ContentPublished: (state, event) => ({ ...state, publishedRevision: event.revision }),
    },
    reply: {
        ReplaceContent: (state) => ({ revision: state.revision }),
        ApproveNote: (state) => ({ revision: state.revision }),
        DeleteNote: (state) => ({ revision: state.revision }),
        ImportContent: (state) => ({ sequence: state.sourceSequence }),
        ActivateContent: (state) => ({ revision: state.revision }),
    },
}) {}
