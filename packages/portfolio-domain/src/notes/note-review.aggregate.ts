import * as Domain from "@alchemy.run/domain";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { requirePortfolioActor } from "../portfolio-authority.middleware.ts";
import { FinalDecision } from "../content/content-state.ts";
import { ReviewFinal } from "../content/review-final.rejection.ts";
import { NoteReviewId } from "./note-review.id.ts";
import { ConfirmNoteReviewQueued, NoteReviewQueued } from "./confirm-note-review-queued.command.ts";
import { ClaimNoteApproval, NoteApprovalClaimed } from "./claim-note-approval.command.ts";
import { NoteApprovalSettled, SettleNoteApproval } from "./settle-note-approval.command.ts";
import { NoteRejected, RecordNoteRejection } from "./record-note-rejection.command.ts";
import { NoteDeleted, RecordNoteDeletion } from "./record-note-deletion.command.ts";
import { ImportNoteDecision, LegacyNoteDecisionImported } from "./import-note-decision.command.ts";
import { NoteApprovalPending } from "./note-approval-pending.rejection.ts";

export const UnclaimedNote = Schema.TaggedStruct("Unclaimed", {});

export const ClaimedNote = Schema.TaggedStruct("Claimed", {});

export const ApprovedNote = Schema.TaggedStruct("Approved", {});

/** `Claimed` reserves the note while `ApproveNote` runs; settling ends it either way. */
export const NoteApproval = Schema.Union([UnclaimedNote, ClaimedNote, ApprovedNote]);

export type NoteApproval = typeof NoteApproval.Type;

const APPROVAL_FROM_STORED = {
    none: UnclaimedNote.make({}),
    claimed: ClaimedNote.make({}),
    approved: ApprovedNote.make({}),
};

const STORED_APPROVAL = { Unclaimed: "none", Claimed: "claimed", Approved: "approved" } as const;

/** The approval as snapshots store it: one literal per state. */
const StoredApproval = Schema.Literals(["none", "claimed", "approved"]).pipe(
    Schema.decodeTo(
        NoteApproval,
        SchemaTransformation.transform({
            decode: (stored) => APPROVAL_FROM_STORED[stored],
            encode: (approval) => STORED_APPROVAL[approval._tag],
        }),
    ),
);

/** Snapshots store each final decision as the flag of the same name. */
const StoredDecisionFlags = Schema.Struct({ rejected: Schema.Boolean, deleted: Schema.Boolean });

/** The persisted snapshot shape. */
const StoredNoteReview = Schema.Struct({
    queued: Schema.Boolean,
    approval: StoredApproval,
    ...StoredDecisionFlags.fields,
});

const ReviewedNote = Schema.Struct({
    queued: Schema.Boolean,
    approval: NoteApproval,
    finalDecisions: Schema.Array(FinalDecision),
});

/**
 * One note's review. `finalDecisions` lists the final decisions recorded, in
 * {@link FinalDecision} order, so a rejection always comes before a deletion.
 * Snapshots keep the stored flag shape.
 */
export const NoteReviewState = StoredNoteReview.pipe(
    Schema.decodeTo(
        ReviewedNote,
        SchemaTransformation.transform<typeof ReviewedNote.Encoded, typeof StoredNoteReview.Type>({
            decode: ({ queued, approval, ...flags }) => ({
                queued,
                approval,
                finalDecisions: FinalDecision.literals.filter((decision) => flags[decision]),
            }),
            encode: ({ queued, approval, finalDecisions }) => ({
                queued,
                approval,
                ...Record.map(StoredDecisionFlags.fields, (_, decision) =>
                    finalDecisions.includes(decision),
                ),
            }),
        }),
    ),
);

export type NoteReviewState = typeof NoteReviewState.Type;

/** Records a final decision once, keeping {@link FinalDecision} order. */
function recordDecision(review: NoteReviewState, decision: FinalDecision): NoteReviewState {
    return {
        ...review,
        finalDecisions: FinalDecision.literals.filter(
            (recorded) => recorded === decision || review.finalDecisions.includes(recorded),
        ),
    };
}

/** What each approval state allows; every command dispatches on the approval here, once. */
interface ApprovalRules {
    readonly claim: () => ReadonlyArray<NoteApprovalClaimed>;
    /** Only a pending claim settles. */
    readonly settle: (settled: NoteApprovalSettled) => ReadonlyArray<NoteApprovalSettled>;
    /** The rejection outcome once no earlier rejection is recorded. */
    readonly reject: (
        review: NoteReviewState,
        id: NoteReviewId,
    ) => Effect.Effect<ReadonlyArray<NoteRejected>, NoteApprovalPending | ReviewFinal>;
}

const APPROVAL_RULES: Record<NoteApproval["_tag"], ApprovalRules> = {
    Unclaimed: {
        claim: () => [new NoteApprovalClaimed()],
        settle: () => [],
        reject: () => Effect.succeed([new NoteRejected()]),
    },
    Claimed: {
        claim: () => [],
        settle: (settled) => [settled],
        reject: () => Effect.fail(new NoteApprovalPending()),
    },
    Approved: {
        claim: () => [],
        settle: () => [],
        // Like the source writer, only a note that is still published refuses rejection.
        reject: (review, id) =>
            Arr.contains(review.finalDecisions, "deleted")
                ? Effect.succeed([new NoteRejected()])
                : Effect.fail(new ReviewFinal({ id, decision: "approved" })),
    },
};

/**
 * One note's moderation lifecycle. Keeping each final decision in its own
 * aggregate bounds every stored value, however long the decision history grows.
 */
export class NoteReview extends Domain.Aggregate("NoteReview", {
    id: NoteReviewId,
    state: NoteReviewState,
    initial: { queued: false, approval: UnclaimedNote.make({}), finalDecisions: [] },
    commands: [
        ConfirmNoteReviewQueued,
        ClaimNoteApproval,
        SettleNoteApproval,
        RecordNoteRejection,
        RecordNoteDeletion,
        ImportNoteDecision,
    ],
    keyOf: (command) => command.reviewId,
    decide: {
        ConfirmNoteReviewQueued: Effect.fn("Portfolio.ConfirmNoteReviewQueued")(function* (state) {
            yield* requirePortfolioActor("notes");

            return state.queued ? [] : [new NoteReviewQueued()];
        }),
        ClaimNoteApproval: Effect.fn("Portfolio.ClaimNoteApproval")(
            function* (state, _command, context) {
                yield* requirePortfolioActor("owner");

                // The decision order reports a rejection before a deletion.
                const recorded = Arr.head(state.finalDecisions);

                if (Option.isSome(recorded))
                    return yield* new ReviewFinal({ id: context.id, decision: recorded.value });

                return APPROVAL_RULES[state.approval._tag].claim();
            },
        ),
        SettleNoteApproval: Effect.fn("Portfolio.SettleNoteApproval")(function* (state, command) {
            yield* requirePortfolioActor("owner");

            return APPROVAL_RULES[state.approval._tag].settle(
                new NoteApprovalSettled({ approved: command.approved }),
            );
        }),
        RecordNoteRejection: Effect.fn("Portfolio.RecordNoteRejection")(
            function* (state, _command, context) {
                yield* requirePortfolioActor("owner");

                if (Arr.contains(state.finalDecisions, "rejected"))
                    return yield* new ReviewFinal({ id: context.id, decision: "rejected" });

                return yield* APPROVAL_RULES[state.approval._tag].reject(state, context.id);
            },
        ),
        RecordNoteDeletion: Effect.fn("Portfolio.RecordNoteDeletion")(function* (state) {
            yield* requirePortfolioActor("owner");

            return Arr.contains(state.finalDecisions, "deleted") ? [] : [new NoteDeleted()];
        }),
        ImportNoteDecision: Effect.fn("Portfolio.ImportNoteDecision")(function* (state, command) {
            yield* requirePortfolioActor("migration");

            return Arr.contains(state.finalDecisions, command.decision)
                ? []
                : [new LegacyNoteDecisionImported({ decision: command.decision })];
        }),
    },
    evolve: {
        NoteReviewQueued: (state) => ({ ...state, queued: true }),
        NoteApprovalClaimed: (state): NoteReviewState => ({
            ...state,
            approval: ClaimedNote.make({}),
        }),
        NoteApprovalSettled: (state, event): NoteReviewState => ({
            ...state,
            approval: event.approved ? ApprovedNote.make({}) : UnclaimedNote.make({}),
        }),
        NoteRejected: (state) => recordDecision(state, "rejected"),
        NoteDeleted: (state) => recordDecision(state, "deleted"),
        LegacyNoteDecisionImported: (state, event) => recordDecision(state, event.decision),
    },
}) {}
