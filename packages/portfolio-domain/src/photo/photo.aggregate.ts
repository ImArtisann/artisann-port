import * as Domain from "@alchemy.run/domain";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { AuthorizePhotoExecution } from "./authorize-photo-execution.command.ts";
import {
    CompletePhotoOperation,
    PhotoOperationCompleted,
} from "./complete-photo-operation.command.ts";
import { InvalidPhotoOperation, PhotoOperationConflict } from "./photo-operation.rejection.ts";
import { PhotoOperationResumed } from "./photo-operation-resumed.event.ts";
import {
    ManagedPhotoKey,
    PhotoOperationsState,
    type PhotoOperationRequest,
    type PhotoOperationState,
} from "./photo-operation.ts";
import { PhotoDeletionPrepared, PreparePhotoDeletion } from "./prepare-photo-deletion.command.ts";
import {
    PhotoOperationUncertain,
    RecordPhotoUncertainty,
} from "./record-photo-uncertainty.command.ts";
import { PhotoDeletionRequested, RequestPhotoDeletion } from "./request-photo-deletion.command.ts";
import { PhotoUploadRequested, RequestPhotoUpload } from "./request-photo-upload.command.ts";
import {
    PhotoOperationReconciled,
    ReconcilePhotoOperation,
} from "./reconcile-photo-operation.command.ts";

function sameRequest(left: PhotoOperationRequest, right: PhotoOperationRequest): boolean {
    if (left._tag !== right._tag || left.key !== right.key || left.actor !== right.actor)
        return false;

    if (Predicate.isTagged(left, "Upload") && Predicate.isTagged(right, "Upload")) {
        return (
            left.tag === right.tag &&
            left.mode === right.mode &&
            left.digest === right.digest &&
            left.size === right.size
        );
    }

    return (
        Predicate.isTagged(left, "Delete") &&
        Predicate.isTagged(right, "Delete") &&
        left.expectedEtag === right.expectedEtag &&
        left.expectedUploadOperationId === right.expectedUploadOperationId
    );
}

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
    state: typeof PhotoOperationsState.Type,
    operationId: string,
    operation: PhotoOperationState,
) {
    return { ...state, operations: { ...state.operations, [operationId]: operation } };
}

function operationAt(
    state: typeof PhotoOperationsState.Type,
    operationId: string,
): Option.Option<PhotoOperationState> {
    return Record.get(state.operations, operationId);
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
    decide: {
        RequestPhotoUpload: (state, command, context) => {
            const request = command.request;

            if (
                context.id !== request.key ||
                !request.key.startsWith(`${request.tag}/`) ||
                (request.actor === "cats" && request.mode !== "create-only")
            )
                return new InvalidPhotoOperation();
            const previous = operationAt(state, command.operationId);

            if (Option.isSome(previous)) {
                if (!sameRequest(previous.value.request, request))
                    return new PhotoOperationConflict();

                // Only the owner's confirmed resume makes an uncertain operation executable again.
                return previous.value.status === "resumable"
                    ? [
                          new PhotoOperationResumed({
                              operationId: command.operationId,
                              generationAfter: previous.value.generation + 1,
                          }),
                      ]
                    : [];
            }

            if (state.active !== null) return new PhotoOperationConflict();

            return [new PhotoUploadRequested({ operationId: command.operationId, request })];
        },
        RequestPhotoDeletion: (state, command, context) => {
            if (context.id !== command.request.key) return new PhotoOperationConflict();
            const previous = operationAt(state, command.operationId);

            if (Option.isSome(previous)) {
                if (!sameRequest(previous.value.request, command.request))
                    return new PhotoOperationConflict();

                return previous.value.status === "resumable"
                    ? [
                          new PhotoOperationResumed({
                              operationId: command.operationId,
                              generationAfter: previous.value.generation + 1,
                          }),
                      ]
                    : [];
            }

            if (state.active !== null) return new PhotoOperationConflict();

            return [
                new PhotoDeletionRequested({
                    operationId: command.operationId,
                    request: command.request,
                }),
            ];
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
            const outcome = command.outcome;

            if (Predicate.isTagged(outcome, "Uploaded")) {
                if (!Predicate.isTagged(operation.request, "Upload"))
                    return new PhotoOperationConflict();

                if (operation.status === "uploaded" && operation.etag === outcome.etag) return [];
            } else if (
                Predicate.isTagged(outcome, "Deleted") ||
                Predicate.isTagged(outcome, "Changed")
            ) {
                if (
                    !Predicate.isTagged(operation.request, "Delete") ||
                    !operation.deletionInspected
                )
                    return new PhotoOperationConflict();

                if (
                    operation.status ===
                    (Predicate.isTagged(outcome, "Deleted") ? "deleted" : "changed")
                )
                    return [];
            } else {
                if (
                    !Predicate.isTagged(operation.request, "Upload") ||
                    operation.request.mode !== "create-only"
                )
                    return new PhotoOperationConflict();

                if (operation.status === "collision") return [];
            }

            if (
                state.active !== command.operationId ||
                (operation.status !== "pending" &&
                    operation.status !== "uncertain" &&
                    operation.status !== "resumable")
            )
                return new PhotoOperationConflict();

            return [new PhotoOperationCompleted({ operationId: command.operationId, outcome })];
        },
        RecordPhotoUncertainty: (state, command) => {
            const found = operationAt(state, command.operationId);

            if (
                Option.isNone(found) ||
                found.value.generation !== command.generation ||
                (Predicate.isTagged(found.value.request, "Upload") ? "r2-upload" : "r2-delete") !==
                    command.stage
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
                (found.value.status !== "pending" &&
                    found.value.status !== "uncertain" &&
                    found.value.status !== "resumable")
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
                onSome: (operation) => ({
                    ...update(state, event.operationId, {
                        ...operation,
                        status: Match.value(event.outcome._tag).pipe(
                            Match.when("Uploaded", (): PhotoOperationState["status"] => "uploaded"),
                            Match.when("Deleted", (): PhotoOperationState["status"] => "deleted"),
                            Match.when("Changed", (): PhotoOperationState["status"] => "changed"),
                            Match.when(
                                "Collision",
                                (): PhotoOperationState["status"] => "collision",
                            ),
                            Match.exhaustive,
                        ),
                        etag: Predicate.isTagged(event.outcome, "Uploaded")
                            ? event.outcome.etag
                            : null,
                    }),
                    active: state.active === event.operationId ? null : state.active,
                }),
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
                onSome: (operation) => ({
                    ...update(state, event.operationId, {
                        ...operation,
                        generation: event.generationAfter,
                        status: event.disposition === "abort" ? "aborted" : "resumable",
                    }),
                    active:
                        event.disposition === "abort" && state.active === event.operationId
                            ? null
                            : state.active,
                }),
            }),
    },
    reply: {
        RequestPhotoUpload: (state) => ({ state }),
        RequestPhotoDeletion: (state) => ({ state }),
        PreparePhotoDeletion: (state) => ({ state }),
        ReconcilePhotoOperation: (state) => ({ state }),
    },
}) {}
