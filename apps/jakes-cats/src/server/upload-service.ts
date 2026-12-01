/**
 * The upload path behind the owner's iOS Shortcut. Bytes are read under the
 * size cap before anything else, transcoded to WebP by the Images binding,
 * written create-only through Portfolio's photo owner, then claimed in D1.
 */
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { photoKey, type PhotoTag } from "@artisann-port/presence/photos";
import { PhotoOwnerClient } from "@artisann-port/presence/photo-owner-client";
import { MAX_PHOTO_EDGE_PX, MAX_UPLOAD_BYTES, type UploadResult } from "#domain/Contracts";
import { HeartsService } from "./hearts-service.ts";
import { nextPhotoId } from "./photo-id.ts";

export class UploadError extends Schema.TaggedError<
    UploadError,
    { readonly brand: unique symbol }
>()("Upload.Error", {
    reason: Schema.Literals(["InvalidImage", "TooLarge", "Unavailable"]),
    cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * The byte stream the Images binding reads. The Workers and DOM declarations
 * of `ReadableStream` differ in their reader types, so this names only the
 * default reader both declare; workerd's own stream satisfies either one.
 */
export interface ImageByteStream {
    getReader(): {
        read(): Promise<
            { readonly done: true } | { readonly done: false; readonly value: Uint8Array }
        >;
        releaseLock(): void;
    };
}

export interface UploadImagesBinding {
    input(stream: ImageByteStream): {
        transform(options: { width: number; height: number; fit: "scale-down" }): {
            output(options: { format: "image/webp"; quality: number }): Promise<{
                response(): { arrayBuffer(): Promise<ArrayBuffer> };
            }>;
        };
    };
}

export class UploadImages extends Context.Service<UploadImages, UploadImagesBinding>()(
    "Upload.Images",
) {}

/** WebP encoder quality for stored photos; visually lossless at card sizes. */
const WEBP_QUALITY = 82;

/**
 * Create-only writes allowed per upload: the first id plus two fresh ones for
 * keys the bucket already holds.
 */
const STORE_ATTEMPTS = 3;

/** The first twelve bytes of any WebP file, big-endian `RIFF….WEBP`. */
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

/** The bytes as the stream the Images binding reads. */
function imageInput(bytes: Uint8Array): ImageByteStream {
    return new ReadableStream<Uint8Array>({
        start: (controller) => {
            controller.enqueue(bytes);
            controller.close();
        },
    });
}

/**
 * Read the whole body while refusing to buffer past `MAX_UPLOAD_BYTES`: the
 * cap is enforced on the bytes that arrive, never on a declared length.
 */
const readCappedBody = Effect.fn("Upload.readCappedBody")(function* (
    body: Uint8Array | ReadableStream<Uint8Array>,
) {
    if (Predicate.isUint8Array(body)) {
        if (body.byteLength > MAX_UPLOAD_BYTES) {
            return yield* new UploadError({ reason: "TooLarge" });
        }

        return body;
    }

    const chunks = yield* Stream.fromReadableStream({
        evaluate: () => body,
        onError: () => new UploadError({ reason: "Unavailable" }),
    }).pipe(
        Stream.mapAccumEffect(
            () => 0,
            (size, chunk: Uint8Array) => {
                const next = size + chunk.byteLength;

                if (next > MAX_UPLOAD_BYTES) {
                    return Effect.fail(new UploadError({ reason: "TooLarge" }));
                }

                return Effect.succeed([next, [chunk]] as const);
            },
        ),
        Stream.runCollect,
        Effect.map((collected) => {
            let length = 0;

            for (const chunk of collected) length += chunk.byteLength;
            const bytes = new Uint8Array(length);
            let offset = 0;

            for (const chunk of collected) {
                bytes.set(chunk, offset);
                offset += chunk.byteLength;
            }

            return bytes;
        }),
    );

    return chunks;
});

export interface UploadOperations {
    readonly upload: (
        tag: PhotoTag,
        body: Uint8Array | ReadableStream<Uint8Array>,
    ) => Effect.Effect<UploadResult, UploadError>;
}

/** Native R2 + Images + D1 upload. Acquisition captures bindings, no I/O. */
export class UploadService extends Context.Service<UploadService, UploadOperations>()(
    "Upload.Service",
    {
        make: Effect.gen(function* () {
            const images = yield* UploadImages;
            const photos = yield* PhotoOwnerClient;
            const hearts = yield* HeartsService;

            const upload = Effect.fn("Upload.upload")(function* (
                tag: PhotoTag,
                body: Uint8Array | ReadableStream<Uint8Array>,
            ) {
                const received = yield* readCappedBody(body);

                const transformed = yield* Effect.tryPromise({
                    try: () =>
                        images
                            .input(imageInput(received))
                            .transform({
                                width: MAX_PHOTO_EDGE_PX,
                                height: MAX_PHOTO_EDGE_PX,
                                fit: "scale-down",
                            })
                            // WebP output always discards EXIF (Cloudflare Images
                            // docs), so phone GPS tags never reach the public object.
                            .output({ format: "image/webp", quality: WEBP_QUALITY }),
                    catch: () => new UploadError({ reason: "InvalidImage" }),
                });

                const encoded = yield* Effect.tryPromise({
                    try: () => transformed.response().arrayBuffer(),
                    catch: () => new UploadError({ reason: "Unavailable" }),
                });

                const stored = new Uint8Array(encoded);

                if (!isWebp(stored)) return yield* new UploadError({ reason: "InvalidImage" });

                // One create-only write under a freshly minted key.
                const storeOnce = Effect.gen(function* () {
                    const id = yield* nextPhotoId;
                    const keyOption = photoKey(tag, id);

                    if (Option.isNone(keyOption))
                        return yield* new UploadError({ reason: "InvalidImage" });
                    const key = keyOption.value;
                    // Keys can collide, so they cannot identify an upload: a shared ID would
                    // replay or conflict with the other upload instead of reporting Collision.
                    const attempt = yield* Effect.sync(() => crypto.randomUUID());

                    return yield* photos.upload({
                        key,
                        tag,
                        bytes: stored,
                        operationId: `cats-upload:${key}:${attempt}`,
                    });
                });

                const created = yield* storeOnce.pipe(
                    Effect.retry({
                        times: STORE_ATTEMPTS - 1,
                        while: (error) =>
                            Predicate.isTagged(error, "PhotoMutationError") &&
                            error.reason === "Collision",
                    }),
                    Effect.catchTag("PhotoMutationError", (error) =>
                        Effect.fail(new UploadError({ reason: "Unavailable", cause: error })),
                    ),
                );

                const { key, url } = created;

                const uploadedAt = DateTime.formatIso(yield* DateTime.now);

                const rollback = photos
                    .delete({
                        key,
                        operationId: `cats-rollback:${created.operationId}`,
                        expectedEtag: created.etag,
                        // Identical bytes share an ETag; only this upload's object may be removed.
                        expectedUploadOperationId: created.operationId,
                    })
                    .pipe(
                        Effect.tapError(() => Effect.logError("Upload rollback failed", key)),
                        Effect.match({ onFailure: () => undefined, onSuccess: () => undefined }),
                    );

                yield* hearts.register(key, tag, uploadedAt).pipe(
                    Effect.mapError(
                        (error) => new UploadError({ reason: "Unavailable", cause: error }),
                    ),
                    Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : rollback)),
                );

                return { key, url, tag, likes: 0 };
            });

            return { upload };
        }),
    },
) {
    static readonly layer = Layer.effect(this, this.make);
}
