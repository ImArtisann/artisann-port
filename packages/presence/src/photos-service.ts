import {
    ManagedPhotoKey,
    PHOTO_WRITER_MAX_BYTES,
    PhotoDeletionRequest,
    PhotoOperationId,
    PhotoOperationOutcome,
    PhotoUploadRequest,
    PhotoWriter,
    PhotoGeneration,
    PhotoOperationState,
    type PhotoUploadMode,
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

export interface PhotoUploadInput {
    readonly key: string;
    readonly tag: PhotoTagValue;
    readonly bytes: Uint8Array;
    readonly operationId: string;
    readonly mode: PhotoUploadMode;
    readonly actor: PhotoWriter;
}

export interface PhotoDeletionInput {
    readonly key: string;
    readonly operationId: string;
    readonly actor: PhotoWriter;
    readonly expectedEtag?: string;
    /** Only an object written by this upload operation may be deleted. */
    readonly expectedUploadOperationId?: string;
}

export const PhotoUploadReceipt = Schema.Struct({
    key: ManagedPhotoKey,
    url: HttpsUrl,
    tag: PhotoTag,
    operationId: PhotoOperationId,
    etag: Schema.NonEmptyString,
});

export type PhotoUploadReceipt = typeof PhotoUploadReceipt.Type;

export const PhotoDeletionReceipt = Schema.Struct({
    key: ManagedPhotoKey,
    operationId: PhotoOperationId,
});

export type PhotoDeletionReceipt = typeof PhotoDeletionReceipt.Type;

const reconciliationIdentity = { key: ManagedPhotoKey, operationId: PhotoOperationId };

const reconciliationEvidence = {
    ...reconciliationIdentity,
    expectedGeneration: PhotoGeneration,
    expectedEtag: Schema.NullOr(Schema.NonEmptyString),
};

export const PhotoReconciliationRequest = Schema.Union([
    Schema.Struct({ ...reconciliationIdentity, action: Schema.Literal("inspect") }),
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
    ...reconciliationIdentity,
    generation: PhotoGeneration,
    status: PhotoOperationState.fields.status,
    requestKind: Schema.Literals(["Upload", "Delete"]),
    evidence: Schema.Literals(["upload-confirmed", "absent", "present"]),
    storageEtag: Schema.NullOr(Schema.NonEmptyString),
    outcome: Schema.Literals(["not-applied", "unknown", "applied"]),
});

export type PhotoReconciliationResult = typeof PhotoReconciliationResult.Type;

const MAX_CURSOR_LENGTH = 4096;

const isPhotoTag = Schema.is(PhotoTag);

const isManagedKey = Schema.is(ManagedPhotoKey);

const isOperationId = Schema.is(PhotoOperationId);

const isWriter = Schema.is(PhotoWriter);

const isArrayBuffer = Schema.is(Schema.instanceOf(ArrayBuffer));

const [UploadedOutcome, DeletedOutcome, CollisionOutcome, ChangedOutcome] =
    PhotoOperationOutcome.members;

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
    host: string,
) {
    const { key, tag, bytes, operationId, mode, actor } = input;

    if (
        !isManagedKey(key) ||
        !isPhotoTag(tag) ||
        !key.startsWith(`${tag}/`) ||
        !isOperationId(operationId) ||
        !isWriter(actor) ||
        (mode !== "create-only" && mode !== "replace")
    ) {
        return yield* new PhotoMutationError({ reason: "InvalidKey", outcome: "not-applied" });
    }

    if (bytes.byteLength > PHOTO_WRITER_MAX_BYTES) {
        return yield* new PhotoMutationError({ reason: "TooLarge", outcome: "not-applied" });
    }

    if (!isWebp(bytes)) {
        return yield* new PhotoMutationError({ reason: "InvalidImage", outcome: "not-applied" });
    }

    const published = photoUrl(key, host);

    if (Option.isNone(published))
        return yield* new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" });

    return published.value;
});

function isValidDeletion(input: PhotoDeletionInput): boolean {
    return (
        isManagedKey(input.key) &&
        isOperationId(input.operationId) &&
        isWriter(input.actor) &&
        input.expectedEtag !== "" &&
        (input.expectedUploadOperationId === undefined ||
            isOperationId(input.expectedUploadOperationId))
    );
}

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

function reconciliationResult(
    key: string,
    operationId: string,
    operation: PhotoOperationState,
    stored: Option.Option<PhotoStoredObject>,
): PhotoReconciliationResult {
    const request = operation.request;

    const confirmedUpload =
        Predicate.isTagged(request, "Upload") &&
        Option.exists(
            stored,
            (object) =>
                object.customMetadata?.photoOperationId === operationId &&
                object.customMetadata.photoDigest === request.digest,
        );

    return {
        key,
        operationId,
        generation: operation.generation,
        status: operation.status,
        requestKind: request._tag,
        storageEtag: Option.getOrNull(Option.map(stored, (object) => object.etag)),
        evidence: confirmedUpload
            ? "upload-confirmed"
            : Option.isNone(stored)
              ? "absent"
              : "present",
        outcome:
            operation.status === "uploaded" || operation.status === "deleted"
                ? "applied"
                : operation.status === "collision" || operation.status === "changed"
                  ? "not-applied"
                  : "unknown",
    };
}

export class PhotosService extends Context.Service<
    PhotosService,
    {
        readonly listPage: (
            tag: PhotoTagValue,
            cursor?: string,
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
            cursor?: string,
        ) {
            if (!isPhotoTag(tag) || (cursor !== undefined && cursor.length > MAX_CURSOR_LENGTH)) {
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
            const url = yield* validateUpload(input, config.assetsHost);
            const digest = yield* digestBytes(bytes);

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

            if (state.status === "collision") {
                return yield* new PhotoMutationError({
                    reason: "Collision",
                    outcome: "not-applied",
                });
            }

            if (state.status === "uploaded" && state.etag !== null) {
                return { key, url, tag, operationId, etag: state.etag };
            }

            if (state.status === "aborted") {
                return yield* new PhotoMutationError({
                    reason: "OperationConflict",
                    outcome: "unknown",
                });
            }

            const previous = yield* Effect.tryPromise({
                try: () => binding.head(key),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(
                Effect.tapError(() =>
                    execute
                        ? domain.uncertain(key, operationId, state.generation, "r2-upload")
                        : Effect.void,
                ),
            );

            const owned = Option.filter(
                previous,
                (object) =>
                    object.customMetadata?.photoOperationId === operationId &&
                    object.customMetadata.photoDigest === digest,
            );

            if (Option.isSome(owned)) {
                yield* domain.complete(
                    key,
                    operationId,
                    state.generation,
                    UploadedOutcome.make({ etag: owned.value.etag }),
                );

                return { key, url, tag, operationId, etag: owned.value.etag };
            }

            if (!execute)
                return yield* new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" });

            if (mode === "create-only" && Option.isSome(previous)) {
                yield* domain.complete(
                    key,
                    operationId,
                    state.generation,
                    CollisionOutcome.make({}),
                );

                return yield* new PhotoMutationError({
                    reason: "Collision",
                    outcome: "not-applied",
                });
            }

            yield* domain.authorize(key, operationId, state.generation);

            const written = yield* Effect.tryPromise({
                try: () =>
                    binding.put(key, bytes, {
                        onlyIf: mode === "create-only" ? { etagDoesNotMatch: "*" } : undefined,
                        customMetadata: { photoOperationId: operationId, photoDigest: digest },
                        httpMetadata: {
                            contentType: "image/webp",
                            cacheControl: "public, max-age=60, must-revalidate",
                        },
                    }),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(
                Effect.tapError(() =>
                    domain.uncertain(key, operationId, state.generation, "r2-upload"),
                ),
            );

            if (Option.isNone(written)) {
                const raced = yield* Effect.tryPromise({
                    try: () => binding.head(key),
                    catch: () =>
                        new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
                }).pipe(
                    Effect.tapError(() =>
                        domain.uncertain(key, operationId, state.generation, "r2-upload"),
                    ),
                );

                const ours = Option.filter(
                    raced,
                    (object) =>
                        object.customMetadata?.photoOperationId === operationId &&
                        object.customMetadata.photoDigest === digest,
                );

                if (Option.isSome(ours)) {
                    yield* domain.complete(
                        key,
                        operationId,
                        state.generation,
                        UploadedOutcome.make({ etag: ours.value.etag }),
                    );

                    return { key, url, tag, operationId, etag: ours.value.etag };
                }

                if (mode !== "create-only") {
                    yield* domain.uncertain(key, operationId, state.generation, "r2-upload");

                    return yield* new PhotoMutationError({
                        reason: "Uncertain",
                        outcome: "unknown",
                    });
                }

                yield* domain.complete(
                    key,
                    operationId,
                    state.generation,
                    CollisionOutcome.make({}),
                );

                return yield* new PhotoMutationError({
                    reason: "Collision",
                    outcome: "not-applied",
                });
            }

            yield* domain.complete(
                key,
                operationId,
                state.generation,
                UploadedOutcome.make({ etag: written.value.etag }),
            );

            return { key, url, tag, operationId, etag: written.value.etag };
        });

        const deletePhoto = Effect.fn("PhotosService.delete")(function* (
            input: PhotoDeletionInput,
        ) {
            const { key, operationId, actor, expectedEtag, expectedUploadOperationId } = input;

            if (!isValidDeletion(input)) {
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

            if (state.status === "deleted") return { key, operationId };

            if (state.status === "aborted") {
                return yield* new PhotoMutationError({
                    reason: "OperationConflict",
                    outcome: "unknown",
                });
            }

            if (state.status === "changed") {
                return yield* new PhotoMutationError({
                    reason: "OperationConflict",
                    outcome: "not-applied",
                });
            }

            const current = yield* Effect.tryPromise({
                try: () => binding.head(key),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(
                Effect.tapError(() =>
                    execute
                        ? domain.uncertain(key, operationId, state.generation, "r2-delete")
                        : Effect.void,
                ),
            );

            const prepared = yield* domain
                .prepareDeletion(
                    key,
                    operationId,
                    state.generation,
                    Option.map(current, (object) => object.etag),
                )
                .pipe(
                    Effect.tapError(() =>
                        execute
                            ? domain.uncertain(key, operationId, state.generation, "r2-delete")
                            : Effect.void,
                    ),
                );

            if (Option.isNone(current)) {
                yield* domain.complete(key, operationId, state.generation, DeletedOutcome.make({}));

                return { key, operationId };
            }

            if (deletionTargetChanged(current.value, prepared, input)) {
                yield* domain.complete(key, operationId, state.generation, ChangedOutcome.make({}));

                return yield* new PhotoMutationError({
                    reason: "OperationConflict",
                    outcome: "not-applied",
                });
            }

            if (!execute)
                return yield* new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" });
            yield* domain.authorize(key, operationId, state.generation);
            // Native R2 cannot fence an external edit between this head and delete.
            yield* Effect.tryPromise({
                try: () => binding.delete(key),
                catch: () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" }),
            }).pipe(
                Effect.tapError(() =>
                    domain.uncertain(key, operationId, state.generation, "r2-delete"),
                ),
            );
            yield* domain.complete(key, operationId, state.generation, DeletedOutcome.make({}));

            return { key, operationId };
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

                const stored = yield* Effect.tryPromise({
                    try: () => binding.head(key),
                    catch: () =>
                        new PhotoMutationError({ reason: "Unavailable", outcome: "unknown" }),
                });

                const inspection = reconciliationResult(key, operationId, operation, stored);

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
                        key,
                        operationId,
                        operation.generation,
                        UploadedOutcome.make({ etag: stored.value.etag }),
                    );
                } else if (request.action === "confirm-deleted") {
                    if (!Predicate.isTagged(operation.request, "Delete") || Option.isSome(stored)) {
                        return yield* new PhotoMutationError({
                            reason: "OperationConflict",
                            outcome: "unknown",
                        });
                    }

                    yield* domain.prepareDeletion(
                        key,
                        operationId,
                        operation.generation,
                        Option.none(),
                    );
                    yield* domain.complete(
                        key,
                        operationId,
                        operation.generation,
                        DeletedOutcome.make({}),
                    );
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

                return reconciliationResult(key, operationId, resolved, stored);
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
