import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ManagedPhotoKey } from "@artisann-port/portfolio-domain/photo/photo-operation";
import {
    ApiUnavailable,
    ContentWriteError,
    PhotoWriteError,
    WriterUnauthorized,
} from "@artisann-port/presence/api-errors";
import {
    ContentWriterAction,
    ContentWriterState,
    ContentWriterResult,
} from "@artisann-port/presence/content-writer";
import {
    PhotoPage,
    photoKey,
    type PhotoId,
    type PhotoKey,
    type PhotoTag,
    type PhotosError,
} from "@artisann-port/presence/photos";
import { PresenceSnapshot } from "@artisann-port/presence/schema";
import { PhotoMutationError } from "@artisann-port/presence/photo-owner-client";
import { BotConfig, contentWriterToken } from "./config.ts";

export class BotStorageError extends Schema.TaggedError<
    BotStorageError,
    { readonly brand: unique symbol }
>()("Discord.BotStorageError", {
    operation: Schema.String,
    status: Schema.NullOr(Schema.Finite),
    reason: Schema.String,
    /** Present when the owner must reconcile this photo operation before retrying. */
    operationId: Schema.optional(Schema.String),
}) {}

export class ContentValidationError extends Schema.TaggedError<
    ContentValidationError,
    { readonly brand: unique symbol }
>()("Discord.ContentValidationError", {
    message: Schema.String,
}) {}

export type ApiStorageFailure =
    | ApiUnavailable
    | ContentWriteError
    | WriterUnauthorized
    | PhotoWriteError
    | PhotosError
    | Cause.TimeoutError;

type ClientFailure = ApiUnavailable | ContentWriteError | WriterUnauthorized | PhotoWriteError;

export interface BotPortfolioClientService {
    readonly contentState: Effect.Effect<ContentWriterState, ClientFailure>;
    readonly applyContent: (
        action: ContentWriterAction,
    ) => Effect.Effect<ContentWriterResult, ClientFailure>;
    readonly photoPage: (tag: PhotoTag, cursor?: string) => Effect.Effect<PhotoPage, ClientFailure>;
    readonly uploadPhoto: (
        tag: PhotoTag,
        photoId: PhotoId,
        bytes: Uint8Array,
    ) => Effect.Effect<string, ClientFailure>;
    readonly deletePhoto: (deletion: PhotoDeletion) => Effect.Effect<void, ClientFailure>;
    readonly presence: Effect.Effect<PresenceSnapshot, ClientFailure>;
    readonly publishPresence: (
        snapshot: PresenceSnapshot,
    ) => Effect.Effect<PresenceSnapshot, ClientFailure>;
}

/** One confirmed photo deletion, as the owner's write endpoint receives it. */
export interface PhotoDeletion {
    readonly key: PhotoKey;
    /** The listed version the owner confirmed; a changed object is never deleted. */
    readonly etag: string;
    /** Reserves the deletion, so a retry after reconciliation resumes it. */
    readonly operationId: string;
}

const UploadedPhoto = Schema.Struct({ key: ManagedPhotoKey });

const DeletedPhoto = Schema.Struct({ key: Schema.String, operationId: Schema.String });

/**
 * Reads a route's own typed refusal from a non-2xx response. `Option.none()`
 * falls back to the generic unavailable failure.
 */
type RefusalReader = (
    response: HttpClientResponse.HttpClientResponse,
) => Effect.Effect<Option.Option<ContentWriteError | PhotoWriteError>>;

const contentRefusal: RefusalReader = HttpClientResponse.matchStatus({
    413: () => Effect.succeedSome(new ContentWriteError({ kind: "capacity" })),
    orElse: (response) =>
        HttpClientResponse.schemaBodyJson(ContentWriteError)(response).pipe(Effect.option),
});

const isPhotoWriteReason = Schema.is(PhotoWriteError.fields.reason);

const photoRefusal: RefusalReader = HttpClientResponse.matchStatus({
    413: () => Effect.succeedSome(new PhotoWriteError({ reason: "TooLarge" })),
    orElse: (response) =>
        HttpClientResponse.schemaBodyJson(PhotoMutationError)(response).pipe(
            Effect.option,
            Effect.map(
                Option.flatMap((failure) =>
                    isPhotoWriteReason(failure.reason)
                        ? Option.some(new PhotoWriteError({ reason: failure.reason }))
                        : Option.none(),
                ),
            ),
        ),
});

/** Presence routes define no typed refusal of their own. */
const noRefusal: RefusalReader = () => Effect.succeedNone;

export class BotPortfolioClient extends Context.Service<
    BotPortfolioClient,
    BotPortfolioClientService
>()("Discord.PortfolioClient") {
    static readonly make = Effect.gen(function* () {
        const config = yield* BotConfig;
        const writerToken = yield* contentWriterToken;
        const client = yield* HttpClient.HttpClient;
        const base = new URL(config.portfolioApiUrl);
        const endpoint = (path: string) => new URL(path, base).href;
        const unavailable = () => new ApiUnavailable({ operation: "portfolio.request" });

        const auth = (request: HttpClientRequest.HttpClientRequest) =>
            request.pipe(HttpClientRequest.bearerToken(writerToken), HttpClientRequest.acceptJson);

        const execute = Effect.fn("BotPortfolio.request")(function* (
            request: HttpClientRequest.HttpClientRequest,
            readRefusal: RefusalReader,
        ) {
            const response = yield* client.execute(request).pipe(Effect.mapError(unavailable));
            const unauthorized = () => Effect.fail(new WriterUnauthorized());

            return yield* HttpClientResponse.matchStatus(response, {
                "2xx": (ok) => Effect.succeed(ok),
                401: unauthorized,
                403: unauthorized,
                orElse: (refused) =>
                    Effect.flatMap(readRefusal(refused), (refusal) =>
                        Effect.fail(Option.getOrElse(refusal, unavailable)),
                    ),
            });
        });

        const decode = <A, I>(
            request: HttpClientRequest.HttpClientRequest,
            schema: Schema.Codec<A, I>,
            readRefusal: RefusalReader,
        ) =>
            execute(request, readRefusal).pipe(
                Effect.flatMap((response) =>
                    HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                        Effect.mapError(unavailable),
                    ),
                ),
            );

        const contentUrl = endpoint("/api/writer/content");
        const presenceUrl = endpoint("/api/writer/presence");
        const photosUrl = endpoint("/api/writer/photos");

        const contentState = decode(
            auth(HttpClientRequest.get(contentUrl)),
            ContentWriterState,
            contentRefusal,
        );

        const applyContent = Effect.fn("BotPortfolio.applyContent")(function* (
            action: ContentWriterAction,
        ) {
            const id = yield* Effect.sync(() => crypto.randomUUID());

            const request = yield* HttpClientRequest.schemaBodyJson(ContentWriterAction)(
                auth(HttpClientRequest.post(contentUrl)).pipe(
                    HttpClientRequest.setHeader("x-command-id", id),
                ),
                action,
            ).pipe(Effect.mapError(unavailable));

            return yield* decode(request, ContentWriterResult, contentRefusal);
        });

        const photoPage = Effect.fn("BotPortfolio.photoPage")(function* (
            tag: PhotoTag,
            cursor?: string,
        ) {
            const request = HttpClientRequest.get(endpoint("/api/photos")).pipe(
                HttpClientRequest.setUrlParam("tag", tag),
                HttpClientRequest.acceptJson,
            );

            return yield* decode(
                cursor === undefined
                    ? request
                    : HttpClientRequest.setUrlParam(request, "cursor", cursor),
                PhotoPage,
                photoRefusal,
            );
        });

        const uploadPhoto = Effect.fn("BotPortfolio.uploadPhoto")(function* (
            tag: PhotoTag,
            photoId: PhotoId,
            bytes: Uint8Array,
        ) {
            const request = auth(HttpClientRequest.post(photosUrl)).pipe(
                HttpClientRequest.setUrlParams({ key: photoKey(tag, photoId), tag }),
                HttpClientRequest.setHeader(
                    "x-photo-operation-id",
                    `discord:upload:${tag}:${photoId}`,
                ),
                HttpClientRequest.setHeader("x-photo-writer", "discord"),
                HttpClientRequest.bodyUint8Array(bytes, "image/webp"),
            );

            return (yield* decode(request, UploadedPhoto, photoRefusal)).key;
        });

        const deletePhoto = Effect.fn("BotPortfolio.deletePhoto")(function* ({
            key,
            etag,
            operationId,
        }: PhotoDeletion) {
            const request = auth(HttpClientRequest.delete(photosUrl)).pipe(
                HttpClientRequest.setUrlParam("key", key),
                HttpClientRequest.setHeader("x-photo-operation-id", operationId),
                HttpClientRequest.setHeader("x-photo-writer", "discord"),
                // The owner refuses deletion when the object changed after it was confirmed.
                HttpClientRequest.setHeader("if-match", etag),
            );

            yield* decode(request, DeletedPhoto, photoRefusal);
        });

        const presence = decode(
            auth(HttpClientRequest.get(presenceUrl)),
            PresenceSnapshot,
            noRefusal,
        );

        const publishPresence = Effect.fn("BotPortfolio.publishPresence")(function* (
            snapshot: PresenceSnapshot,
        ) {
            const request = yield* HttpClientRequest.schemaBodyJson(PresenceSnapshot)(
                auth(HttpClientRequest.post(presenceUrl)),
                snapshot,
            ).pipe(Effect.mapError(unavailable));

            return yield* decode(request, PresenceSnapshot, noRefusal);
        });

        return BotPortfolioClient.of({
            contentState,
            applyContent,
            photoPage,
            uploadPhoto,
            deletePhoto,
            presence,
            publishPresence,
        });
    });

    static readonly layer = Layer.effect(this, this.make);
}

/** The HTTP status and reason a content writer refusal is reported with, per kind. */
const CONTENT_WRITE_REFUSALS: Readonly<
    Record<ContentWriteError["kind"], Pick<BotStorageError, "status" | "reason">>
> = {
    conflict: { status: 409, reason: "Conflict" },
    validation: { status: 422, reason: "Validation" },
    capacity: { status: 422, reason: "Validation" },
    unavailable: { status: null, reason: "Unavailable" },
};

/** The sanitized storage error for every way a bounded Portfolio API call can fail. */
export function apiStorageError(operation: string, error: ApiStorageFailure): BotStorageError {
    return Match.valueTags(error, {
        TimeoutError: () => new BotStorageError({ operation, status: null, reason: "Timeout" }),
        ContentWriteError: ({ kind }) =>
            new BotStorageError({ operation, ...CONTENT_WRITE_REFUSALS[kind] }),
        WriterUnauthorized: () =>
            new BotStorageError({ operation, status: 401, reason: "Unauthorized" }),
        PhotoWriteError: ({ reason }) => new BotStorageError({ operation, status: 422, reason }),
        ApiUnavailable: () =>
            new BotStorageError({ operation, status: null, reason: "Unavailable" }),
        "Photos.Error": () =>
            new BotStorageError({ operation, status: null, reason: "Unavailable" }),
    });
}

export const boundedApiOperation = <A, R>(
    operation: string,
    effect: Effect.Effect<A, ApiStorageFailure, R>,
): Effect.Effect<A, BotStorageError, R> =>
    effect.pipe(
        Effect.timeout("15 seconds"),
        Effect.mapError((error) => apiStorageError(operation, error)),
    );
