import {
    ManagedPhotoKey,
    PHOTO_WRITER_MAX_BYTES,
    PhotoDeletionRequest,
    PhotoOperationId,
    PhotoChangedOutcome,
    PhotoCollisionOutcome,
    PhotoDeletedOutcome,
    PhotoUploadedOutcome,
    PhotoUploadRequest,
    PhotoWriter,
    PhotoGeneration,
    PhotoOperationState,
    PhotoUploadMode,
    type PhotoOperationStatus,
} from "@artisann-port/portfolio-domain/photo/photo-operation";
import { HttpsUrl } from "@artisann-port/portfolio-domain/content";
import type { R2Bucket } from "@cloudflare/workers-types";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { ApiUnavailable } from "./api-errors.ts";
import { PhotoDomainService, PhotoMutationError } from "./photo-domain-service.ts";
import {
    PhotoListCursor,
    PhotoTag,
    photoUrl,
    readPhotos,
    type PhotoPage as PhotoPageValue,
    type PhotoTag as PhotoTagValue,
    type PhotosR2Binding,
} from "./photos.ts";

export interface PhotoStoredObject {
    readonly etag: string;
    readonly customMetadata?: Record<string, string>;
}

export interface PhotosR2MutationBinding extends PhotosR2Binding {
    readonly head: (key: string) => Promise<Option.Option<PhotoStoredObject>>;
    readonly put: (
        key: string,
        bytes: Uint8Array,
        options: {
            readonly onlyIf?: { readonly etagDoesNotMatch: string };
            readonly customMetadata: Record<string, string>;
            readonly httpMetadata: { readonly contentType: string; readonly cacheControl: string };
        },
    ) => Promise<Option.Option<PhotoStoredObject>>;
    readonly delete: (key: string) => Promise<void>;
}

/** One wrap of the native bucket at the composition root; null becomes None, calls and arguments pass through unchanged. */
export function photosR2MutationBinding(
    bucket: Pick<R2Bucket, "head" | "put" | "delete" | "list">,
): PhotosR2MutationBinding {
    return {
        list: (options) => bucket.list(options),
        head: (key) => bucket.head(key).then(Option.fromNullOr),
        put: (key, bytes, options) => bucket.put(key, bytes, options).then(Option.fromNullOr),
        delete: (key) => bucket.delete(key),
    };
}

export class PhotosBinding extends Context.Service<PhotosBinding, PhotosR2MutationBinding>()(
    "Photos.Binding",
) {}

export interface PhotosConfigValue {
    readonly assetsHost: string;
}

export class PhotosConfig extends Context.Service<PhotosConfig, PhotosConfigValue>()(
    "Photos.Config",
) {}

/** What an upload names before its operation begins. */
const PhotoUploadTarget = Schema.Struct({
    key: ManagedPhotoKey,
    tag: PhotoTag,
    operationId: PhotoOperationId,
    mode: PhotoUploadMode,
    actor: PhotoWriter,
});

export type PhotoUploadInput = typeof PhotoUploadTarget.Type & { readonly bytes: Uint8Array };

const PhotoDeletionTarget = Schema.Struct({
    key: ManagedPhotoKey,
    operationId: PhotoOperationId,
    actor: PhotoWriter,
    expectedEtag: Schema.optional(Schema.NonEmptyString),
    /** Only an object written by this upload operation may be deleted. */
    expectedUploadOperationId: Schema.optional(PhotoOperationId),
});

export type PhotoDeletionInput = typeof PhotoDeletionTarget.Type;

export const PhotoUploadReceipt = Schema.Struct({
    key: ManagedPhotoKey,
    url: HttpsUrl,
    tag: PhotoTag,
    operationId: PhotoOperationId,
    etag: Schema.NonEmptyString,
});

export type PhotoUploadReceipt = typeof PhotoUploadReceipt.Type;

/** The managed key and operation that a deletion receipt, reconciliation and its result all name. */
const PhotoOperationIdentity = Schema.Struct({
    key: ManagedPhotoKey,
    operationId: PhotoOperationId,
});

type PhotoOperationIdentity = typeof PhotoOperationIdentity.Type;

export const PhotoDeletionReceipt = PhotoOperationIdentity;

export type PhotoDeletionReceipt = PhotoOperationIdentity;

const reconciliationEvidence = {
    ...PhotoOperationIdentity.fields,
    expectedGeneration: PhotoGeneration,
    expectedEtag: Schema.NullOr(Schema.NonEmptyString),
};

export const PhotoReconciliationRequest = Schema.Union([
    Schema.Struct({ ...PhotoOperationIdentity.fields, action: Schema.Literal("inspect") }),
    Schema.Struct({ ...reconciliationEvidence, action: Schema.Literal("recover-confirmed") }),
    Schema.Struct({
        ...reconciliationEvidence,
        action: Schema.Literals(["resume", "abort", "confirm-deleted"]),
        confirmation: Schema.Literal("original-writer-stopped"),
    }),
]);

export type PhotoReconciliationInput = typeof PhotoReconciliationRequest.Type & {
    readonly actor: PhotoWriter;
};

export const PhotoReconciliationResult = Schema.Struct({
    ...PhotoOperationIdentity.fields,
    generation: PhotoGeneration,
    status: PhotoOperationState.fields.status,
    requestKind: Schema.Literals(["Upload", "Delete"]),
    evidence: Schema.Literals(["upload-confirmed", "absent", "present"]),
    storageEtag: Schema.NullOr(Schema.NonEmptyString),
    outcome: Schema.Literals(["not-applied", "unknown", "applied"]),
});

export type PhotoReconciliationResult = typeof PhotoReconciliationResult.Type;

const isPhotoTag = Schema.is(PhotoTag);

const isListCursor = Schema.is(PhotoListCursor);

const isUploadTarget = Schema.is(PhotoUploadTarget);

const isDeletionTarget = Schema.is(PhotoDeletionTarget);

const isArrayBuffer = Schema.is(Schema.instanceOf(ArrayBuffer));

function isWebp(bytes: Uint8Array): boolean {
    return (
        bytes.byteLength >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
    );
}

/** The custom metadata an upload writes on its object: which operation stored which bytes. */
type PhotoUploadStamp = {
    readonly photoOperationId: string;
    readonly photoDigest: string;
};

function carriesStamp(object: PhotoStoredObject, stamp: PhotoUploadStamp): boolean {
    return (
        object.customMetadata?.photoOperationId === stamp.photoOperationId &&
        object.customMetadata.photoDigest === stamp.photoDigest
    );
}

function isArrayBufferBacked(bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> {
    return isArrayBuffer(bytes.buffer);
}

const digestBytes = Effect.fn("Photos.digest")(function* (bytes: Uint8Array) {
    if (!isArrayBufferBacked(bytes)) {
        return yield* new PhotoMutationError({ reason: "InvalidImage", outcome: "not-applied" });
    }

    const digest = yield* Effect.tryPromise({
        try: () => crypto.subtle.digest("SHA-256", bytes),
        catch: () => new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" }),
    });

    let hex = "";

    for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");

    return hex;
});

/** The published URL of an upload that passes every check made before its operation begins. */
const validateUpload = Effect.fn("PhotosService.validateUpload")(function* (
    input: PhotoUploadInput,
    config: PhotosConfigValue,
) {
    // A managed key always lives under its own collection's prefix.
    if (!isUploadTarget(input) || !input.key.startsWith(`${input.tag}/`)) {
        return yield* new PhotoMutationError({ reason: "InvalidKey", outcome: "not-applied" });
    }

    if (input.bytes.byteLength > PHOTO_WRITER_MAX_BYTES) {
        return yield* new PhotoMutationError({ reason: "TooLarge", outcome: "not-applied" });
    }

    if (!isWebp(input.bytes)) {
        return yield* new PhotoMutationError({ reason: "InvalidImage", outcome: "not-applied" });
    }

    const published = photoUrl(input.key, config.assetsHost);

    if (Option.isNone(published))
        return yield* new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" });

    return published.value;
});

/** The stored object is not the one the deletion prepared for, or not the one its caller expects. */
function deletionTargetChanged(
    object: PhotoStoredObject,
    prepared: PhotoOperationState,
    input: PhotoDeletionInput,
): boolean {
    return (
        object.etag !== prepared.deletionEtag ||
        (input.expectedEtag !== undefined && object.etag !== input.expectedEtag) ||
        (input.expectedUploadOperationId !== undefined &&
            object.customMetadata?.photoOperationId !== input.expectedUploadOperationId)
    );
}

/**
 * What each operation status means: whether storage reflects it, and what a caller that has
 * just begun the operation does — answer as applied, run it, or refuse with that reason. A new
 * status fails to compile until it has both.
 */
const OPERATION_STATUS: Readonly<
    Record<
        PhotoOperationStatus,
        {
            readonly outcome: PhotoReconciliationResult["outcome"];
            readonly onBegin: "applied" | "run" | "Collision" | "OperationConflict";
        }
    >
> = {
    pending: { outcome: "unknown", onBegin: "run" },
    uncertain: { outcome: "unknown", onBegin: "run" },
    resumable: { outcome: "unknown", onBegin: "run" },
    aborted: { outcome: "unknown", onBegin: "OperationConflict" },
    uploaded: { outcome: "applied", onBegin: "applied" },
    deleted: { outcome: "applied", onBegin: "applied" },
    collision: { outcome: "not-applied", onBegin: "Collision" },
    changed: { outcome: "not-applied", onBegin: "OperationConflict" },
};

/** Whether a just-begun operation was already applied or should run; a settled refusal fails. */
function begunDecision(
    operation: PhotoOperationState,
): Effect.Effect<"applied" | "run", PhotoMutationError> {
    const { outcome, onBegin } = OPERATION_STATUS[operation.status];

    return onBegin === "applied" || onBegin === "run"
        ? Effect.succeed(onBegin)
        : Effect.fail(new PhotoMutationError({ reason: onBegin, outcome }));
}

function reconciliationResult(
    identity: PhotoOperationIdentity,
    operation: PhotoOperationState,
    stored: Option.Option<PhotoStoredObject>,
): PhotoReconciliationResult {
    const request = operation.request;

    const confirmedUpload =
        Predicate.isTagged(request, "Upload") &&
        Option.exists(stored, (object) =>
            carriesStamp(object, {
                photoOperationId: identity.operationId,
                photoDigest: request.digest,
            }),
        );

    return {
        key: identity.key,
        operationId: identity.operationId,
        generation: operation.generation,
        status: operation.status,
        requestKind: request._tag,
        storageEtag: Option.getOrNull(Option.map(stored, (object) => object.etag)),
        evidence: confirmedUpload
            ? "upload-confirmed"
            : Option.isNone(stored)
              ? "absent"
              : "present",
        outcome: OPERATION_STATUS[operation.status].outcome,
    };
}

export class PhotosService extends Context.Service<
    PhotosService,
    {
        readonly listPage: (
            tag: PhotoTagValue,
            cursor?: PhotoListCursor,
        ) => Effect.Effect<PhotoPageValue, ApiUnavailable>;
        readonly reconcile: (
            input: PhotoReconciliationInput,
        ) => Effect.Effect<PhotoReconciliationResult, PhotoMutationError>;
        readonly upload: (
            input: PhotoUploadInput,
        ) => Effect.Effect<PhotoUploadReceipt, PhotoMutationError>;
        readonly delete: (
            input: PhotoDeletionInput,
        ) => Effect.Effect<PhotoDeletionReceipt, PhotoMutationError>;
    }
>()("Photos.Service", {
    make: Effect.gen(function* () {
        const binding = yield* PhotosBinding;
        const config = yield* PhotosConfig;
        const domain = yield* PhotoDomainService;

        const listPage = Effect.fn("PhotosService.listPage")(function* (
            tag: PhotoTagValue,
            cursor?: PhotoListCursor,
        ) {
            if (!isPhotoTag(tag) || (cursor !== undefined && !isListCursor(cursor))) {
                return yield* new ApiUnavailable({ operation: "photos.list" });
            }

            return yield* readPhotos(
                binding,
                tag,
                Option.fromUndefinedOr(cursor),
                config.assetsHost,
            ).pipe(
                Effect.tapError((error) =>
                    Effect.logWarning("PhotosService.listPage failed", error._tag),
                ),
                Effect.mapError(() => new ApiUnavailable({ operation: "photos.list" })),
            );
        });

        const upload = Effect.fn("PhotosService.upload")(function* (input: PhotoUploadInput) {
            const { key, tag, bytes, operationId, mode, actor } = input;
            const url = yield* validateUpload(input, config);
            const digest = yield* digestBytes(bytes);
            const stamp: PhotoUploadStamp = { photoOperationId: operationId, photoDigest: digest };
            const receipt = (etag: string) => ({ key, url, tag, operationId, etag });

            const { operation: state, execute } = yield* domain.begin(
                operationId,
                PhotoUploadRequest.make({
                    key,
                    tag,
                    actor,
                    mode,
                    digest,
                    size: bytes.byteLength,
                }),
            );

            const begun = yield* begunDecision(state);

            // An upload recorded without its ETag is confirmed against storage instead.
            if (begun === "applied" && state.etag !== null) return receipt(state.etag);

            const execution = { key, operationId, generation: state.generation };

            const previous = yield* Effect.tryPromise({
                try: () => binding.head(key),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(
                Effect.tapError(() =>
                    execute ? domain.uncertain(execution, "r2-upload") : Effect.void,
                ),
            );

            const owned = Option.filter(previous, (object) => carriesStamp(object, stamp));

            if (Option.isSome(owned)) {
                yield* domain.complete(
                    execution,
                    PhotoUploadedOutcome.make({ etag: owned.value.etag }),
                );

                return receipt(owned.value.etag);
            }

            if (!execute)
                return yield* new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" });

            if (mode === "create-only" && Option.isSome(previous)) {
                yield* domain.complete(execution, PhotoCollisionOutcome.make({}));

                return yield* new PhotoMutationError({
                    reason: "Collision",
                    outcome: "not-applied",
                });
            }

            yield* domain.authorize(execution);

            const written = yield* Effect.tryPromise({
                try: () =>
                    binding.put(key, bytes, {
                        onlyIf: mode === "create-only" ? { etagDoesNotMatch: "*" } : undefined,
                        customMetadata: stamp,
                        httpMetadata: {
                            contentType: "image/webp",
                            cacheControl: "public, max-age=60, must-revalidate",
                        },
                    }),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(Effect.tapError(() => domain.uncertain(execution, "r2-upload")));

            if (Option.isNone(written)) {
                const raced = yield* Effect.tryPromise({
                    try: () => binding.head(key),
                    catch: () =>
                        new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                }).pipe(Effect.tapError(() => domain.uncertain(execution, "r2-upload")));

                const ours = Option.filter(raced, (object) => carriesStamp(object, stamp));

                if (Option.isSome(ours)) {
                    yield* domain.complete(
                        execution,
                        PhotoUploadedOutcome.make({ etag: ours.value.etag }),
                    );

                    return receipt(ours.value.etag);
                }

                if (mode !== "create-only") {
                    yield* domain.uncertain(execution, "r2-upload");

                    return yield* new PhotoMutationError({
                        reason: "Uncertain",
                        outcome: "unknown",
                    });
                }

                yield* domain.complete(execution, PhotoCollisionOutcome.make({}));

                return yield* new PhotoMutationError({
                    reason: "Collision",
                    outcome: "not-applied",
                });
            }

            yield* domain.complete(
                execution,
                PhotoUploadedOutcome.make({ etag: written.value.etag }),
            );

            return receipt(written.value.etag);
        });

        const deletePhoto = Effect.fn("PhotosService.delete")(function* (
            input: PhotoDeletionInput,
        ) {
            const { key, operationId, actor, expectedEtag, expectedUploadOperationId } = input;
            const receipt: PhotoDeletionReceipt = { key, operationId };

            if (!isDeletionTarget(input)) {
                return yield* new PhotoMutationError({
                    reason: "InvalidKey",
                    outcome: "not-applied",
                });
            }

            const { operation: state, execute } = yield* domain.begin(
                operationId,
                PhotoDeletionRequest.make({
                    key,
                    actor,
                    expectedEtag: expectedEtag ?? null,
                    expectedUploadOperationId: expectedUploadOperationId ?? null,
                }),
            );

            if ((yield* begunDecision(state)) === "applied") return receipt;

            const execution = { key, operationId, generation: state.generation };

            const current = yield* Effect.tryPromise({
                try: () => binding.head(key),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(
                Effect.tapError(() =>
                    execute ? domain.uncertain(execution, "r2-delete") : Effect.void,
                ),
            );

            const prepared = yield* domain
                .prepareDeletion(
                    execution,
                    Option.map(current, (object) => object.etag),
                )
                .pipe(
                    Effect.tapError(() =>
                        execute ? domain.uncertain(execution, "r2-delete") : Effect.void,
                    ),
                );

            if (Option.isNone(current)) {
                yield* domain.complete(execution, PhotoDeletedOutcome.make({}));

                return receipt;
            }

            if (deletionTargetChanged(current.value, prepared, input)) {
                yield* domain.complete(execution, PhotoChangedOutcome.make({}));

                return yield* new PhotoMutationError({
                    reason: "OperationConflict",
                    outcome: "not-applied",
                });
            }

            if (!execute)
                return yield* new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" });
            yield* domain.authorize(execution);
            // Native R2 cannot fence an external edit between this head and delete.
            yield* Effect.tryPromise({
                try: () => binding.delete(key),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(Effect.tapError(() => domain.uncertain(execution, "r2-delete")));
            yield* domain.complete(execution, PhotoDeletedOutcome.make({}));

            return receipt;
        });

        const reconcile = Effect.fn("PhotosService.reconcile")(
            function* (input: PhotoReconciliationInput) {
                if (input.actor !== "owner") {
                    return yield* new PhotoMutationError({
                        reason: "Unauthorized",
                        outcome: "not-applied",
                    });
                }

                const request = yield* Schema.decodeEffect(PhotoReconciliationRequest)(input).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PhotosService.reconcile failed", error._tag),
                    ),
                    Effect.mapError(
                        () =>
                            new PhotoMutationError({
                                reason: "InvalidKey",
                                outcome: "not-applied",
                            }),
                    ),
                );

                const { key, operationId } = request;
                const operation = yield* domain.lookup(key, operationId);
                const execution = { key, operationId, generation: operation.generation };

                const stored = yield* Effect.tryPromise({
                    try: () => binding.head(key),
                    catch: () =>
                        new PhotoMutationError({ reason: "Unavailable", outcome: "unknown" }),
                });

                const inspection = reconciliationResult(request, operation, stored);

                if (request.action === "inspect") return inspection;

                if (
                    operation.generation !== request.expectedGeneration ||
                    inspection.storageEtag !== request.expectedEtag
                ) {
                    return yield* new PhotoMutationError({
                        reason: "OperationConflict",
                        outcome: "unknown",
                    });
                }

                if (request.action === "recover-confirmed") {
                    if (inspection.evidence !== "upload-confirmed" || Option.isNone(stored)) {
                        return yield* new PhotoMutationError({
                            reason: "OperationConflict",
                            outcome: "unknown",
                        });
                    }

                    yield* domain.complete(
                        execution,
                        PhotoUploadedOutcome.make({ etag: stored.value.etag }),
                    );
                } else if (request.action === "confirm-deleted") {
                    if (!Predicate.isTagged(operation.request, "Delete") || Option.isSome(stored)) {
                        return yield* new PhotoMutationError({
                            reason: "OperationConflict",
                            outcome: "unknown",
                        });
                    }

                    yield* domain.prepareDeletion(execution, Option.none());
                    yield* domain.complete(execution, PhotoDeletedOutcome.make({}));
                } else {
                    if (request.action === "abort" && inspection.evidence === "upload-confirmed") {
                        return yield* new PhotoMutationError({
                            reason: "OperationConflict",
                            outcome: "unknown",
                        });
                    }

                    yield* domain.reconcile(key, {
                        operationId,
                        expectedGeneration: request.expectedGeneration,
                        disposition: request.action,
                        observedEtag: Option.fromNullOr(inspection.storageEtag),
                        actor: input.actor,
                        confirmation: request.confirmation,
                    });
                }

                const resolved = yield* domain.lookup(key, operationId);

                return reconciliationResult(request, resolved, stored);
            },
            Effect.timeoutOrElse({
                duration: "15 seconds",
                orElse: () =>
                    Effect.fail(
                        new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                    ),
            }),
        );

        return { listPage, upload, delete: deletePhoto, reconcile };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

export const PhotosLive = PhotosService.layer;
