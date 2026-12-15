import { PhotoOperations } from "@artisann-port/portfolio-domain/photo/photo.aggregate";
import { AuthorizePhotoExecution } from "@artisann-port/portfolio-domain/photo/authorize-photo-execution.command";
import { CompletePhotoOperation } from "@artisann-port/portfolio-domain/photo/complete-photo-operation.command";
import {
    ManagedPhotoKey,
    PhotoGeneration,
    PhotoOperationId,
    type PhotoOperationOutcome,
    type PhotoOperationState,
    type PhotoOperationsState,
    type PhotoOperationRequest,
    type PhotoWriter,
} from "@artisann-port/portfolio-domain/photo/photo-operation";
import { PreparePhotoDeletion } from "@artisann-port/portfolio-domain/photo/prepare-photo-deletion.command";
import { ReconcilePhotoOperation } from "@artisann-port/portfolio-domain/photo/reconcile-photo-operation.command";
import { RequestPhotoUpload } from "@artisann-port/portfolio-domain/photo/request-photo-upload.command";
import { RequestPhotoDeletion } from "@artisann-port/portfolio-domain/photo/request-photo-deletion.command";
import {
    RecordPhotoUncertainty,
    type PhotoUncertaintyStage,
} from "@artisann-port/portfolio-domain/photo/record-photo-uncertainty.command";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

export class PhotoMutationError extends Schema.TaggedError<
    PhotoMutationError,
    { readonly brand: unique symbol }
>()("PhotoMutationError", {
    reason: Schema.Literals([
        "InvalidKey",
        "InvalidImage",
        "TooLarge",
        "Collision",
        "OperationConflict",
        "Unavailable",
        "Uncertain",
        "Partial",
        "Unauthorized",
    ]),
    outcome: Schema.Literals(["not-applied", "unknown", "applied"]),
}) {}

export interface PhotoOperationStart {
    readonly operation: PhotoOperationState;
    readonly execute: boolean;
}

/** One attempt of a photo operation: its managed key, its operation, and that attempt's generation. */
export const PhotoExecution = Schema.Struct({
    key: ManagedPhotoKey,
    operationId: PhotoOperationId,
    generation: PhotoGeneration,
});

export type PhotoExecution = typeof PhotoExecution.Type;

/** The state the aggregate holds for `operationId`, failing with `missing` when it holds none. */
function operationIn(
    state: PhotoOperationsState,
    operationId: PhotoOperationId,
    missing: PhotoMutationError,
): Effect.Effect<PhotoOperationState, PhotoMutationError> {
    return Effect.fromOption(Record.get(state.operations, operationId)).pipe(
        Effect.mapError(() => missing),
    );
}

/** An operator's ruling on a stalled operation; the observed ETag is absent when R2 holds no object. */
export interface PhotoOperatorDecision {
    readonly operationId: PhotoOperationId;
    readonly expectedGeneration: PhotoExecution["generation"];
    readonly disposition: "resume" | "abort";
    readonly observedEtag: Option.Option<string>;
    readonly actor: PhotoWriter;
    readonly confirmation: "original-writer-stopped";
}

export class PhotoDomainService extends Context.Service<
    PhotoDomainService,
    {
        readonly begin: (
            operationId: PhotoOperationId,
            request: PhotoOperationRequest,
        ) => Effect.Effect<PhotoOperationStart, PhotoMutationError>;
        readonly lookup: (
            key: PhotoExecution["key"],
            operationId: PhotoOperationId,
        ) => Effect.Effect<PhotoOperationState, PhotoMutationError>;
        readonly authorize: (execution: PhotoExecution) => Effect.Effect<void, PhotoMutationError>;
        readonly prepareDeletion: (
            execution: PhotoExecution,
            etag: Option.Option<string>,
        ) => Effect.Effect<PhotoOperationState, PhotoMutationError>;
        readonly complete: (
            execution: PhotoExecution,
            outcome: PhotoOperationOutcome,
        ) => Effect.Effect<void, PhotoMutationError>;
        readonly uncertain: (
            execution: PhotoExecution,
            stage: PhotoUncertaintyStage,
        ) => Effect.Effect<void, PhotoMutationError>;
        readonly reconcile: (
            key: PhotoExecution["key"],
            decision: PhotoOperatorDecision,
        ) => Effect.Effect<PhotoOperationState, PhotoMutationError>;
    }
>()("PhotoDomain.Service", {
    make: Effect.gen(function* () {
        const operations = yield* PhotoOperations;

        const lookup = Effect.fn("PhotoDomain.lookup")(function* (
            key: PhotoExecution["key"],
            operationId: PhotoOperationId,
        ) {
            const state = yield* operations
                .get(key)
                .pipe(
                    Effect.catchDefect(() =>
                        Effect.fail(
                            new PhotoMutationError({ reason: "Unavailable", outcome: "unknown" }),
                        ),
                    ),
                );

            return yield* operationIn(
                state,
                operationId,
                new PhotoMutationError({ reason: "OperationConflict", outcome: "unknown" }),
            );
        });

        const begin = Effect.fn("PhotoDomain.begin")(function* (
            operationId: PhotoOperationId,
            request: PhotoOperationRequest,
        ) {
            const command = Match.valueTags(request, {
                Upload: (upload) =>
                    new RequestPhotoUpload({ key: request.key, operationId, request: upload }),
                Delete: (deletion) =>
                    new RequestPhotoDeletion({ key: request.key, operationId, request: deletion }),
            });

            const receipt = yield* operations.send(command).pipe(
                Effect.tapError((error) =>
                    Effect.logWarning("PhotoDomain.begin failed", error._tag),
                ),
                Effect.mapError(
                    () =>
                        new PhotoMutationError({
                            reason: "OperationConflict",
                            outcome: "not-applied",
                        }),
                ),
                Effect.catchDefect(() =>
                    Effect.fail(
                        new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" }),
                    ),
                ),
            );

            const operation = yield* operationIn(
                receipt.reply.state,
                operationId,
                new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" }),
            );

            return { operation, execute: receipt.events.length > 0 };
        });

        const authorize = Effect.fn("PhotoDomain.authorize")(function* ({
            key,
            operationId,
            generation,
        }: PhotoExecution) {
            yield* operations
                .send(new AuthorizePhotoExecution({ key, operationId, generation }))
                .pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PhotoDomain.authorize failed", error._tag),
                    ),
                    Effect.mapError(
                        () =>
                            new PhotoMutationError({
                                reason: "OperationConflict",
                                outcome: "unknown",
                            }),
                    ),
                    Effect.catchDefect(() =>
                        Effect.fail(
                            new PhotoMutationError({ reason: "Unavailable", outcome: "unknown" }),
                        ),
                    ),
                );
        });

        const prepareDeletion = Effect.fn("PhotoDomain.prepareDeletion")(function* (
            { key, operationId, generation }: PhotoExecution,
            etag: Option.Option<string>,
        ) {
            const receipt = yield* operations
                .send(
                    new PreparePhotoDeletion({
                        key,
                        operationId,
                        generation,
                        etag: Option.getOrNull(etag),
                    }),
                )
                .pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PhotoDomain.prepareDeletion failed", error._tag),
                    ),
                    Effect.mapError(
                        () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                    ),
                    Effect.catchDefect(() =>
                        Effect.fail(
                            new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                        ),
                    ),
                );

            return yield* operationIn(
                receipt.reply.state,
                operationId,
                new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            );
        });

        const complete = Effect.fn("PhotoDomain.complete")(function* (
            { key, operationId, generation }: PhotoExecution,
            outcome: PhotoOperationOutcome,
        ) {
            const failure =
                Predicate.isTagged(outcome, "Uploaded") || Predicate.isTagged(outcome, "Deleted")
                    ? new PhotoMutationError({ reason: "Partial", outcome: "applied" })
                    : new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" });

            yield* operations
                .send(new CompletePhotoOperation({ key, operationId, generation, outcome }), {
                    commandId: `${operationId}:complete:${generation}`,
                })
                .pipe(
                    Effect.mapError(() => failure),
                    Effect.catchDefect(() => Effect.fail(failure)),
                );
        });

        const uncertain = Effect.fn("PhotoDomain.uncertain")(function* (
            { key, operationId, generation }: PhotoExecution,
            stage: PhotoUncertaintyStage,
        ) {
            yield* operations
                .send(new RecordPhotoUncertainty({ key, operationId, generation, stage }))
                .pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PhotoDomain.uncertain failed", error._tag),
                    ),
                    Effect.mapError(
                        () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                    ),
                    Effect.catchDefect(() =>
                        Effect.fail(
                            new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                        ),
                    ),
                );
        });

        const reconcile = Effect.fn("PhotoDomain.reconcile")(function* (
            key: PhotoExecution["key"],
            decision: PhotoOperatorDecision,
        ) {
            const receipt = yield* operations
                .send(
                    new ReconcilePhotoOperation({
                        key,
                        ...decision,
                        observedEtag: Option.getOrNull(decision.observedEtag),
                    }),
                )
                .pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PhotoDomain.reconcile failed", error._tag),
                    ),
                    Effect.mapError(
                        () =>
                            new PhotoMutationError({
                                reason: "OperationConflict",
                                outcome: "unknown",
                            }),
                    ),
                    Effect.catchDefect(() =>
                        Effect.fail(
                            new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                        ),
                    ),
                );

            return yield* operationIn(
                receipt.reply.state,
                decision.operationId,
                new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            );
        });

        return {
            begin,
            lookup,
            authorize,
            prepareDeletion,
            complete,
            uncertain,
            reconcile,
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

/** The hosting Portfolio model supplies PhotoOperations; this layer never creates another model. */
export const PhotoDomainLive = PhotoDomainService.layer;
