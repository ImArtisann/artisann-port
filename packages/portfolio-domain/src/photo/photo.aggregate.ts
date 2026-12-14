import * as Domain from "@alchemy.run/domain";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { AuthorizePhotoExecution } from "./authorize-photo-execution.command.ts";
import {
    CompletePhotoOperation,
    PhotoOperationCompleted,
} from "./complete-photo-operation.command.ts";
import { InvalidPhotoOperation, PhotoOperationConflict } from "./photo-operation.rejection.ts";
import { PhotoOperationResumed } from "./photo-operation-resumed.event.ts";
import {
    ManagedPhotoKey,
    PhotoOperationRequest,
    PhotoOperationStatus,
    PhotoOperationsState,
    PhotoUploadMode,
    PhotoUploadRequest,
    type PhotoOperationId,
    type PhotoOperationOutcome,
    type PhotoOperationState,
} from "./photo-operation.ts";
import { PhotoDeletionPrepared, PreparePhotoDeletion } from "./prepare-photo-deletion.command.ts";
import {
    PhotoOperationUncertain,
    RecordPhotoUncertainty,
    type PhotoUncertaintyStage,
} from "./record-photo-uncertainty.command.ts";
import { PhotoDeletionRequested, RequestPhotoDeletion } from "./request-photo-deletion.command.ts";
import { PhotoUploadRequested, RequestPhotoUpload } from "./request-photo-upload.command.ts";
import {
    PhotoOperationReconciled,
    ReconcilePhotoOperation,
} from "./reconcile-photo-operation.command.ts";

const sameRequest = Schema.toEquivalence(PhotoOperationRequest);

/** Statuses that still hold the key's reservation, awaiting completion or reconciliation. */
const isUnsettled = Schema.is(PhotoOperationStatus.pick(["pending", "uncertain", "resumable"]));

/** An upload that refuses to overwrite an existing object. */
const isCreateOnlyUpload = Schema.is(
    PhotoUploadRequest.mapFields((fields) => ({
        ...fields,
        mode: PhotoUploadMode.pick(["create-only"]),
    })),
);

/** The R2 call a request makes, which is the only stage it can leave uncertain. */
const uncertaintyStage = Match.type<PhotoOperationRequest>().pipe(
    Match.tagsExhaustive({
        Upload: (): PhotoUncertaintyStage => "r2-upload",
        Delete: (): PhotoUncertaintyStage => "r2-delete",
    }),
);

/** What an outcome records on its operation, and which operations may report it. */
interface Settlement {
    readonly status: PhotoOperationStatus;
    readonly etag: PhotoOperationState["etag"];
    readonly reportedBy: (operation: PhotoOperationState) => boolean;
}

/** A deletion reports its result only after it inspected the object it may remove. */
function isInspectedDeletion(operation: PhotoOperationState): boolean {
    return Predicate.isTagged(operation.request, "Delete") && operation.deletionInspected;
}

const settlement = Match.type<PhotoOperationOutcome>().pipe(
    Match.tagsExhaustive({
        Uploaded: ({ etag }): Settlement => ({
            status: "uploaded",
            etag,
            reportedBy: (operation) => Predicate.isTagged(operation.request, "Upload"),
        }),
        Deleted: (): Settlement => ({
            status: "deleted",
            etag: null,
            reportedBy: isInspectedDeletion,
        }),
        Changed: (): Settlement => ({
            status: "changed",
            etag: null,
            reportedBy: isInspectedDeletion,
        }),
        Collision: (): Settlement => ({
            status: "collision",
            etag: null,
            reportedBy: (operation) => isCreateOnlyUpload(operation.request),
        }),
    }),
);

function pending(request: PhotoOperationRequest): PhotoOperationState {
    return {
        request,
        status: "pending",
        etag: null,
        deletionInspected: false,
        deletionEtag: null,
        generation: 0,
    };
}

function update(
    state: PhotoOperationsState,
    operationId: PhotoOperationId,
    operation: PhotoOperationState,
) {
    return { ...state, operations: { ...state.operations, [operationId]: operation } };
}

function operationAt(
    state: PhotoOperationsState,
    operationId: PhotoOperationId,
): Option.Option<PhotoOperationState> {
    return Record.get(state.operations, operationId);
}

/**
 * Reserves the key for a new operation. A retry of the same request replays it, and only
 * the owner's confirmed resume makes an uncertain operation executable again.
 */
function reserve<Requested>(
    state: PhotoOperationsState,
    operationId: PhotoOperationId,
    request: PhotoOperationRequest,
    requested: () => Requested,
) {
    const previous = operationAt(state, operationId);

    if (Option.isSome(previous)) {
        if (!sameRequest(previous.value.request, request)) return new PhotoOperationConflict();

        return previous.value.status === "resumable"
            ? [
                  new PhotoOperationResumed({
                      operationId,
                      generationAfter: previous.value.generation + 1,
                  }),
              ]
            : [];
    }

    if (state.active !== null) return new PhotoOperationConflict();

    return [requested()];
}

/** Per-key reservations fence owner writes. Receipts never determine live R2 availability. */
export class PhotoOperations extends Domain.Aggregate("PhotoOperations", {
    id: ManagedPhotoKey,
    state: PhotoOperationsState,
    initial: { active: null, operations: {} },
    commands: [
        RequestPhotoUpload,
        RequestPhotoDeletion,
        PreparePhotoDeletion,
        AuthorizePhotoExecution,
        CompletePhotoOperation,
        RecordPhotoUncertainty,
        ReconcilePhotoOperation,
    ],
    keyOf: (command) => command.key,
    decide: {
        RequestPhotoUpload: (state, command, context) => {
            const request = command.request;

            // Cats may only add photos, never replace one.
            if (
                context.id !== request.key ||
                !request.key.startsWith(`${request.tag}/`) ||
                (request.actor === "cats" && !isCreateOnlyUpload(request))
            )
                return new InvalidPhotoOperation();

            return reserve(
                state,
                command.operationId,
                request,
                () => new PhotoUploadRequested({ operationId: command.operationId, request }),
            );
        },
        RequestPhotoDeletion: (state, command, context) => {
            if (context.id !== command.request.key) return new PhotoOperationConflict();

            return reserve(
                state,
                command.operationId,
                command.request,
                () =>
                    new PhotoDeletionRequested({
                        operationId: command.operationId,
                        request: command.request,
                    }),
            );
        },
        PreparePhotoDeletion: (state, command) => {
            const found = operationAt(state, command.operationId);

            if (
                Option.isNone(found) ||
                !Predicate.isTagged(found.value.request, "Delete") ||
                found.value.generation !== command.generation
            )
                return new PhotoOperationConflict();

            if (found.value.deletionInspected) return [];

            if (state.active !== command.operationId) return new PhotoOperationConflict();

            return [
                new PhotoDeletionPrepared({ operationId: command.operationId, etag: command.etag }),
            ];
        },
        CompletePhotoOperation: (state, command) => {
            const found = operationAt(state, command.operationId);

            if (Option.isNone(found) || found.value.generation !== command.generation)
                return new PhotoOperationConflict();
            const operation = found.value;
            const outcome = settlement(command.outcome);

            if (!outcome.reportedBy(operation)) return new PhotoOperationConflict();

            // A retried report of the outcome already recorded changes nothing.
            if (operation.status === outcome.status && operation.etag === outcome.etag) return [];

            if (state.active !== command.operationId || !isUnsettled(operation.status))
                return new PhotoOperationConflict();

            return [
                new PhotoOperationCompleted({
                    operationId: command.operationId,
                    outcome: command.outcome,
                }),
            ];
        },
        RecordPhotoUncertainty: (state, command) => {
            const found = operationAt(state, command.operationId);

            if (
                Option.isNone(found) ||
                found.value.generation !== command.generation ||
                uncertaintyStage(found.value.request) !== command.stage
            )
                return new PhotoOperationConflict();

            return found.value.status === "pending"
                ? [
                      new PhotoOperationUncertain({
                          operationId: command.operationId,
                          stage: command.stage,
                      }),
                  ]
                : [];
        },
        AuthorizePhotoExecution: (state, command) => {
            const operation = operationAt(state, command.operationId);

            return Option.isSome(operation) &&
                operation.value.generation === command.generation &&
                operation.value.status === "pending" &&
                state.active === command.operationId
                ? []
                : new PhotoOperationConflict();
        },
        ReconcilePhotoOperation: (state, command) => {
            if (command.actor !== "owner") return new InvalidPhotoOperation();
            const found = operationAt(state, command.operationId);

            if (
                Option.isNone(found) ||
                found.value.generation !== command.expectedGeneration ||
                state.active !== command.operationId ||
                !isUnsettled(found.value.status)
            )
                return new PhotoOperationConflict();

            return [
                new PhotoOperationReconciled({
                    operationId: command.operationId,
                    disposition: command.disposition,
                    observedEtag: command.observedEtag,
                    confirmation: command.confirmation,
                    generationAfter: found.value.generation + 1,
                }),
            ];
        },
    },
    evolve: {
        PhotoUploadRequested: (state, event) => ({
            ...update(state, event.operationId, pending(event.request)),
            active: event.operationId,
        }),
        PhotoDeletionRequested: (state, event) => ({
            ...update(state, event.operationId, pending(event.request)),
            active: event.operationId,
        }),
        PhotoDeletionPrepared: (state, event) =>
            Option.match(operationAt(state, event.operationId), {
                onNone: () => state,
                onSome: (operation) =>
                    update(state, event.operationId, {
                        ...operation,
                        deletionInspected: true,
                        deletionEtag: event.etag,
                    }),
            }),
        PhotoOperationCompleted: (state, event) =>
            Option.match(operationAt(state, event.operationId), {
                onNone: () => state,
                onSome: (operation) => {
                    const { status, etag } = settlement(event.outcome);

                    return {
                        ...update(state, event.operationId, { ...operation, status, etag }),
                        active: state.active === event.operationId ? null : state.active,
                    };
                },
            }),
        PhotoOperationUncertain: (state, event) =>
            Option.match(operationAt(state, event.operationId), {
                onNone: () => state,
                onSome: (operation) =>
                    update(state, event.operationId, { ...operation, status: "uncertain" }),
            }),
        PhotoOperationResumed: (state, event) =>
            Option.match(operationAt(state, event.operationId), {
                onNone: () => state,
                onSome: (operation) =>
                    update(state, event.operationId, {
                        ...operation,
                        status: "pending",
                        generation: event.generationAfter,
                    }),
            }),
        PhotoOperationReconciled: (state, event) =>
            Option.match(operationAt(state, event.operationId), {
                onNone: () => state,
                onSome: (operation) => {
                    const aborted = event.disposition === "abort";

                    return {
                        ...update(state, event.operationId, {
                            ...operation,
                            generation: event.generationAfter,
                            status: aborted ? "aborted" : "resumable",
                        }),
                        active: aborted && state.active === event.operationId ? null : state.active,
                    };
                },
            }),
    },
    reply: {
        RequestPhotoUpload: (state) => ({ state }),
        RequestPhotoDeletion: (state) => ({ state }),
        PreparePhotoDeletion: (state) => ({ state }),
        ReconcilePhotoOperation: (state) => ({ state }),
    },
}) {}
