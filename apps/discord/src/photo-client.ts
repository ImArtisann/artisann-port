import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
    collectPhotos,
    photoKey,
    type Photo,
    type PhotoId,
    type PhotoTag,
} from "@artisann-port/presence/photos";
import {
    BotPortfolioClient,
    BotStorageError,
    boundedApiOperation,
    type ApiStorageFailure,
} from "./portfolio-client.ts";

/** One listed photo version the owner confirmed for deletion. */
export interface ConfirmedPhotoVersion {
    readonly tag: PhotoTag;
    readonly photoId: PhotoId;
    /** The listed ETag; it also names the deletion operation. */
    readonly etag: string;
}

export interface BotPhotoClientService {
    readonly listPhotos: (tag: PhotoTag) => Effect.Effect<ReadonlyArray<Photo>, BotStorageError>;
    readonly putPhoto: (
        tag: PhotoTag,
        photoId: PhotoId,
        bytes: Uint8Array,
    ) => Effect.Effect<string, BotStorageError>;
    readonly deletePhoto: (version: ConfirmedPhotoVersion) => Effect.Effect<void, BotStorageError>;
}

export class BotPhotoClient extends Context.Service<BotPhotoClient, BotPhotoClientService>()(
    "Discord.BotPhotoClient",
) {
    static readonly make = Effect.gen(function* () {
        const clients = yield* BotPortfolioClient;

        const listPhotos = Effect.fn("BotPhotoClient.listPhotos")(function* (tag: PhotoTag) {
            return yield* boundedApiOperation(
                "listPhotos",
                collectPhotos<ApiStorageFailure, never>(tag, (cursor) =>
                    clients.photoPage(tag, Option.getOrUndefined(cursor)),
                ),
            );
        });

        const putPhoto = Effect.fn("BotPhotoClient.putPhoto")(function* (
            tag: PhotoTag,
            photoId: PhotoId,
            bytes: Uint8Array,
        ) {
            return yield* boundedApiOperation("putPhoto", clients.uploadPhoto(tag, photoId, bytes));
        });

        const deletePhoto = Effect.fn("BotPhotoClient.deletePhoto")(function* ({
            tag,
            photoId,
            etag,
        }: ConfirmedPhotoVersion) {
            const key = photoKey(tag, photoId);
            // One confirmed object version is one operation: a retry after owner
            // reconciliation must reuse the reserved ID, and a changed object gets a new one.
            const operationId = `discord:delete:${tag}:${photoId}:${etag}`;
            yield* boundedApiOperation(
                "deletePhoto",
                clients.deletePhoto({ key, etag, operationId }),
            ).pipe(
                // Unknown outcomes can keep the key reserved; reconciliation needs this ID.
                Effect.mapError((error) =>
                    error.status === null
                        ? new BotStorageError({
                              operation: error.operation,
                              status: error.status,
                              reason: error.reason,
                              operationId,
                          })
                        : error,
                ),
                Effect.tapError((error) =>
                    error.operationId === undefined
                        ? Effect.void
                        : Effect.logWarning("Photo deletion outcome unknown").pipe(
                              Effect.annotateLogs({ key, operationId }),
                          ),
                ),
            );
        });

        return BotPhotoClient.of({ listPhotos, putPhoto, deletePhoto });
    });

    static readonly layer = Layer.effect(this, this.make);
}
