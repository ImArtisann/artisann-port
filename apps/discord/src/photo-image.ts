/**
 * Attachment download and image normalization for photo uploads.
 *
 * Uploads download only Discord-hosted attachment URLs and decode the bytes
 * with sharp (never trusting MIME or filename claims), producing a
 * metadata-free WebP for R2.
 */
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import sharp from "sharp";
import { describeError } from "./interaction-jobs.ts";

/** Hard upload cap, enforced on the declared size and the actual bytes. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const DISCORD_ATTACHMENT_HOSTS: readonly string[] = ["cdn.discordapp.com", "media.discordapp.net"];

const DOWNLOAD_TIMEOUT = "30 seconds";

const MAX_PIXELS = 40_000_000;

const MAX_DIMENSION = 1920;

/**
 * Anything wrong with an upload, in one sanitized user-facing error. The
 * cause is kept for logs only; messages never contain URLs or file names.
 */
export class AttachmentError extends Schema.TaggedError<
    AttachmentError,
    { readonly brand: unique symbol }
>()("Discord.AttachmentError", {
    message: Schema.String,
    cause: Schema.Defect(),
}) {}

/**
 * An attachment URL validated before any network access: HTTPS only, Discord's
 * attachment CDNs, a regular or ephemeral attachment path, no credentials,
 * no custom port. Signed query parameters are preserved for the download.
 */
export const AttachmentUrl = Schema.String.check(
    // URL normalizes an explicit `:443` to an empty `port`, but the request
    // boundary must reject custom ports (including that explicit default).
    Schema.makeFilter(
        (raw: string) => !(raw.slice("https://".length).split("/", 1)[0] ?? "").includes(":"),
    ),
).pipe(
    Schema.decodeTo(
        Schema.URLFromString.check(
            Schema.makeFilter(
                (url: URL) =>
                    url.protocol === "https:" &&
                    DISCORD_ATTACHMENT_HOSTS.includes(url.hostname) &&
                    (url.pathname.startsWith("/attachments/") ||
                        url.pathname.startsWith("/ephemeral-attachments/")) &&
                    url.port === "" &&
                    url.username === "" &&
                    url.password === "",
            ),
        ),
    ),
    Schema.brand("Discord.AttachmentUrl"),
);

export type AttachmentUrl = typeof AttachmentUrl.Type;

/** `None` means the caller answers with a validation response. */
export const parseAttachmentUrl = Schema.decodeOption(AttachmentUrl);

/**
 * Map a download failure to one sanitized attachment error. A cap breach or
 * any other error this module already authored passes through unchanged; only
 * transport failures are relabelled, and a timeout is never confused with one.
 */
const downloadFailure = (cause: unknown): AttachmentError =>
    Schema.is(AttachmentError)(cause)
        ? cause
        : new AttachmentError({
              message: Cause.isTimeoutError(cause)
                  ? "Attachment download timed out."
                  : "Attachment could not be downloaded.",
              cause: describeError(cause),
          });

/**
 * Download an attachment through the unsigned platform client with redirects
 * forbidden, collecting at most {@link MAX_ATTACHMENT_BYTES} bytes — a larger
 * body aborts mid-stream instead of buffering to disk.
 */
export const downloadAttachment = (
    client: HttpClient.HttpClient,
    url: AttachmentUrl,
): Effect.Effect<Buffer, AttachmentError, never> =>
    Effect.gen(function* () {
        const response = yield* client
            .execute(HttpClientRequest.get(url.href))
            .pipe(
                Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
                Effect.timeout(DOWNLOAD_TIMEOUT),
                Effect.mapError(downloadFailure),
            );

        if (response.status !== 200) {
            return yield* new AttachmentError({
                message: "Attachment is no longer available.",
                cause: undefined,
            });
        }

        // The parts are appended, never re-copied per chunk; the fold runs
        // once inside this effect, so the mutable accumulator cannot be shared.
        const parts: Uint8Array[] = [];
        let size = 0;
        yield* response.stream.pipe(
            Stream.runForEach((chunk) => {
                size += chunk.byteLength;

                if (size > MAX_ATTACHMENT_BYTES) {
                    return Effect.fail(
                        new AttachmentError({
                            message: "Attachments must be 20 MiB or smaller.",
                            cause: undefined,
                        }),
                    );
                }

                parts.push(chunk);

                return Effect.void;
            }),
            Effect.timeout(DOWNLOAD_TIMEOUT),
            Effect.mapError(downloadFailure),
        );

        return Buffer.concat(parts);
    });

/** The normalized upload: metadata-free WebP bytes plus decoder-measured size. */
export interface NormalizedImage {
    readonly bytes: Uint8Array;
    readonly width: number;
    readonly height: number;
}

/**
 * Whether decoder metadata names an accepted upload format: JPEG, PNG, WebP,
 * or AVIF, which sharp reports as HEIF with AV1 compression.
 */
const isAcceptedFormat = Schema.is(
    Schema.Union([
        Schema.Struct({ format: Schema.Literals(["jpeg", "png", "webp"]) }),
        Schema.Struct({
            format: Schema.Literal("heif"),
            compression: Schema.Literal("av1"),
            mediaType: Schema.Literal("image/avif"),
        }),
    ]),
);

const decodeStillImage = (input: Buffer): Promise<NormalizedImage> =>
    sharp(input, {
        failOn: "warning",
        limitInputPixels: MAX_PIXELS,
    })
        .metadata()
        .then((metadata) => {
            if (!isAcceptedFormat(metadata)) {
                throw new Error("only JPEG, PNG, WebP and AVIF images are accepted");
            }

            if (metadata.pages !== undefined && metadata.pages > 1) {
                throw new Error("animated or multi-page images are not supported");
            }

            return sharp(input, { failOn: "warning", limitInputPixels: MAX_PIXELS })
                .autoOrient()
                .resize({
                    width: MAX_DIMENSION,
                    height: MAX_DIMENSION,
                    fit: "inside",
                    withoutEnlargement: true,
                })
                .webp({ quality: 82 })
                .toBuffer({ resolveWithObject: true })
                .then((output) => {
                    if (output.info.format !== "webp") {
                        throw new Error("encoder produced an unexpected format");
                    }

                    return {
                        bytes: output.data,
                        width: output.info.width,
                        height: output.info.height,
                    };
                });
        });

/** Decode and normalize one image's bytes; rejects everything non-still-image. */
export const normalizeImage = (
    bytes: Uint8Array,
): Effect.Effect<NormalizedImage, AttachmentError> =>
    Effect.tryPromise({
        try: () => {
            const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

            return decodeStillImage(input);
        },
        catch: (cause) =>
            new AttachmentError({
                message: "That file could not be read as a still image.",
                cause,
            }),
    });

/**
 * Image normalization serialized behind one permit, so parallel owner
 * commands cannot exhaust VPS memory decoding several images at once.
 */
export interface ImageNormalizerService {
    readonly normalize: (bytes: Uint8Array) => Effect.Effect<NormalizedImage, AttachmentError>;
}

export class ImageNormalizer extends Context.Service<ImageNormalizer, ImageNormalizerService>()(
    "@artisann-port/discord/ImageNormalizer",
) {
    static readonly make = Effect.map(Semaphore.make(1), (semaphore): ImageNormalizerService => ({
        normalize: (bytes: Uint8Array) => semaphore.withPermits(1)(normalizeImage(bytes)),
    }));

    static readonly layer = Layer.effect(this, this.make);
}
