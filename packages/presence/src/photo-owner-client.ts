import {
    ManagedPhotoKey,
    PhotoCollection,
    PhotoOperationId,
} from "@artisann-port/portfolio-domain/photo/photo-operation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { PhotoMutationError } from "./photo-domain-service.ts";
import {
    PhotoUploadReceipt as UploadReceipt,
    PhotoDeletionReceipt as DeleteReceipt,
} from "./photos-service.ts";

export { PhotoMutationError } from "./photo-domain-service.ts";

export interface PhotoOwnerConfigValue {
    readonly origin: string;
    readonly token: Redacted.Redacted<string>;
}

export class PhotoOwnerConfig extends Context.Service<PhotoOwnerConfig, PhotoOwnerConfigValue>()(
    "PhotoOwner.Config",
) {}

const UploadInput = Schema.Struct({
    key: ManagedPhotoKey,
    tag: PhotoCollection,
    operationId: PhotoOperationId,
});

const DeleteInput = Schema.Struct({
    key: ManagedPhotoKey,
    operationId: PhotoOperationId,
    expectedEtag: Schema.optionalKey(Schema.NonEmptyString),
    expectedUploadOperationId: Schema.optionalKey(PhotoOperationId),
});

export interface PhotoOwnerUploadInput extends Schema.Schema.Type<typeof UploadInput> {
    readonly bytes: Uint8Array;
}

export type PhotoOwnerDeletionInput = typeof DeleteInput.Type;

export type PhotoOwnerUploadReceipt = UploadReceipt;

export type PhotoOwnerDeletionReceipt = DeleteReceipt;

const uncertain = () => new PhotoMutationError({ reason: "Uncertain", outcome: "unknown" });

const LOOPBACK_HOSTS = {
    localhost: true,
    "127.0.0.1": true,
    "[::1]": true,
} as const;

export class PhotoOwnerClient extends Context.Service<
    PhotoOwnerClient,
    {
        readonly upload: (
            input: PhotoOwnerUploadInput,
        ) => Effect.Effect<PhotoOwnerUploadReceipt, PhotoMutationError>;
        readonly delete: (
            input: PhotoOwnerDeletionInput,
        ) => Effect.Effect<PhotoOwnerDeletionReceipt, PhotoMutationError>;
    }
>()("PhotoOwner.Client", {
    make: Effect.gen(function* () {
        const config = yield* PhotoOwnerConfig;
        const client = yield* HttpClient.HttpClient;

        const base = yield* Effect.try({
            try: () => new URL(config.origin),
            catch: () => new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" }),
        });

        if (
            // The writer token rides on every request; plaintext is acceptable only on loopback.
            !(
                base.protocol === "https:" ||
                (base.protocol === "http:" && Object.hasOwn(LOOPBACK_HOSTS, base.hostname))
            ) ||
            base.username !== "" ||
            base.password !== "" ||
            base.pathname !== "/" ||
            base.search !== "" ||
            base.hash !== "" ||
            Redacted.value(config.token).trim() === ""
        ) {
            return yield* new PhotoMutationError({ reason: "Unavailable", outcome: "not-applied" });
        }

        const endpoint = new URL("/api/writer/photos", base).href;

        const execute = Effect.fn("PhotoOwner.request")(function* (
            request: HttpClientRequest.HttpClientRequest,
        ) {
            const response = yield* client.execute(request).pipe(Effect.mapError(uncertain));

            const unauthorized = () =>
                Effect.fail(
                    new PhotoMutationError({ reason: "Unauthorized", outcome: "not-applied" }),
                );

            return yield* HttpClientResponse.matchStatus(response, {
                "2xx": (accepted) => Effect.succeed(accepted),
                401: unauthorized,
                403: unauthorized,
                // The owner answers every other refusal with its typed failure.
                orElse: (refused) =>
                    HttpClientResponse.schemaBodyJson(PhotoMutationError)(refused).pipe(
                        Effect.mapError(uncertain),
                        Effect.flatMap((failure) => Effect.fail(failure)),
                    ),
            });
        });

        const upload = Effect.fn("PhotoOwner.upload")(
            function* (input: PhotoOwnerUploadInput) {
                yield* Schema.decodeEffect(UploadInput)(input).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PhotoOwner.upload failed", error._tag),
                    ),
                    Effect.mapError(
                        () =>
                            new PhotoMutationError({
                                reason: "InvalidKey",
                                outcome: "not-applied",
                            }),
                    ),
                );

                const request = HttpClientRequest.post(endpoint).pipe(
                    HttpClientRequest.setUrlParams({ key: input.key, tag: input.tag }),
                    HttpClientRequest.bearerToken(config.token),
                    HttpClientRequest.acceptJson,
                    HttpClientRequest.setHeader("x-photo-operation-id", input.operationId),
                    HttpClientRequest.setHeader("x-photo-writer", "cats"),
                    HttpClientRequest.setHeader("if-none-match", "*"),
                    HttpClientRequest.bodyUint8Array(input.bytes, "image/webp"),
                );

                const response = yield* execute(request);

                const receipt = yield* HttpClientResponse.schemaBodyJson(UploadReceipt)(
                    response,
                ).pipe(Effect.mapError(uncertain));

                if (
                    receipt.key !== input.key ||
                    receipt.tag !== input.tag ||
                    receipt.operationId !== input.operationId ||
                    new URL(receipt.url).pathname !== `/${input.key}`
                )
                    return yield* uncertain();

                return receipt;
            },
            Effect.timeoutOrElse({
                duration: "15 seconds",
                orElse: () => Effect.fail(uncertain()),
            }),
        );

        const deletePhoto = Effect.fn("PhotoOwner.delete")(
            function* (input: PhotoOwnerDeletionInput) {
                yield* Schema.decodeEffect(DeleteInput)(input).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PhotoOwner.delete failed", error._tag),
                    ),
                    Effect.mapError(
                        () =>
                            new PhotoMutationError({
                                reason: "InvalidKey",
                                outcome: "not-applied",
                            }),
                    ),
                );

                const request = HttpClientRequest.delete(endpoint).pipe(
                    HttpClientRequest.setUrlParam("key", input.key),
                    HttpClientRequest.bearerToken(config.token),
                    HttpClientRequest.acceptJson,
                    HttpClientRequest.setHeader("x-photo-operation-id", input.operationId),
                    HttpClientRequest.setHeader("x-photo-writer", "cats"),
                    (request) =>
                        input.expectedEtag === undefined
                            ? request
                            : HttpClientRequest.setHeader(request, "if-match", input.expectedEtag),
                    (request) =>
                        input.expectedUploadOperationId === undefined
                            ? request
                            : HttpClientRequest.setHeader(
                                  request,
                                  "x-photo-expected-operation-id",
                                  input.expectedUploadOperationId,
                              ),
                );

                const response = yield* execute(request);

                const receipt = yield* HttpClientResponse.schemaBodyJson(DeleteReceipt)(
                    response,
                ).pipe(Effect.mapError(uncertain));

                if (receipt.key !== input.key || receipt.operationId !== input.operationId)
                    return yield* uncertain();

                return receipt;
            },
            Effect.timeoutOrElse({
                duration: "15 seconds",
                orElse: () => Effect.fail(uncertain()),
            }),
        );

        return { upload, delete: deletePhoto };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

export const PhotoOwnerClientLive = PhotoOwnerClient.layer;
