/**
 * Secret-gated photo upload for the owner. One endpoint, one purpose: take a
 * photo from an iOS Shortcut share sheet and put it in the site's managed
 * `cats/` collection.
 *
 * iOS Shortcut recipe
 * -------------------
 * 1. Share Sheet: receive Images (or Files).
 * 2. Convert Image → JPEG (Cloudflare Images rejects HEIC input, so this step
 *    is required for photos taken on iPhone).
 * 3. Get Contents of URL:
 *    - URL: `https://jakes.cat/api/photos?tag=cats`
 *    - Method: POST
 *    - Headers: `Authorization: Bearer <CONTENT_WRITER_TOKEN>`
 *    - Request Body: File
 * 4. The response is `{ key, url, tag, likes }` for the stored WebP; the photo
 *    appears in the deck on the next visit.
 *
 * The token is the same `CONTENT_WRITER_TOKEN` the presence Worker accepts, so
 * it is never embedded in this bundle.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { PhotoTag } from "@artisann-port/presence/photos";
import { MAX_UPLOAD_BYTES } from "#domain/Contracts";
import { isAuthorized } from "./auth.ts";
import { capRequestBody, isBodyTooLarge } from "./body-limit.ts";
import { UploadError, UploadService } from "./upload-service.ts";

/**
 * Multipart framing (boundaries, headers, field names) rides on top of the
 * file itself, so a declared length is only rejected well past the real cap.
 * This ceiling bounds the framing a parser may buffer; the file bytes inside
 * still have to satisfy the smaller `MAX_UPLOAD_BYTES` cap.
 */
const MULTIPART_FRAMING_BYTES = 64 * 1024;

/** The largest request, file and multipart framing together, the route reads. */
const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_BYTES + MULTIPART_FRAMING_BYTES;

/** A multipart field that carries bytes rather than text. */
const UploadFile = Schema.instanceOf(File);

const decodeUploadFile = Schema.decodeUnknownOption(UploadFile);

/** A JSON answer that is never cached. */
function jsonResponse(status: number, body: Schema.Json): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
        },
    });
}

/** A refusal; `code` is stable, `message` is for the Shortcut's author. */
const errorResponse = (status: number, code: string, message: string) =>
    jsonResponse(status, { error: { code, message } });

/** The refusal a client can act on, for each reason an upload fails. */
const UPLOAD_FAILURES = {
    TooLarge: {
        status: 413,
        code: "too_large",
        message: `Photos must be at most ${MAX_UPLOAD_BYTES} bytes.`,
    },
    InvalidImage: {
        status: 400,
        code: "invalid_image",
        message: "That body is not a readable image. Convert HEIC photos to JPEG before uploading.",
    },
    Unavailable: {
        status: 503,
        code: "unavailable",
        message: "Photo storage is unavailable; try again.",
    },
} satisfies Record<
    UploadError["reason"],
    { readonly status: number; readonly code: string; readonly message: string }
>;

/** The file field named `photo`, else the first file field, in form order. */
function firstFile(form: FormData): Option.Option<File> {
    const named = Option.fromNullOr(form.get("photo")).pipe(Option.flatMap(decodeUploadFile));

    if (Option.isSome(named)) return named;

    for (const value of form.values()) {
        const decoded = decodeUploadFile(value);

        if (Option.isSome(decoded)) return decoded;
    }

    return Option.none();
}

/**
 * The upload bytes as a stream. Multipart bodies are decoded so `curl -F` and
 * Shortcuts that post a form both work; anything else is read as the raw body.
 * The multipart parser buffers what it is handed, so the request is capped on
 * its real byte stream before `formData()` reads it — a missing or lying
 * `Content-Length` never widens the ceiling. The file's own bytes are capped
 * downstream as well, on the stream that reaches storage.
 */
function readUploadBody(
    request: Request,
): Effect.Effect<Uint8Array | ReadableStream<Uint8Array>, UploadError> {
    const contentType = request.headers.get("content-type") ?? "";

    if (!contentType.startsWith("multipart/form-data")) {
        return Effect.succeed(request.body ?? new Uint8Array());
    }

    const bounded = capRequestBody(request, MAX_UPLOAD_REQUEST_BYTES);

    return Effect.gen(function* () {
        const form = yield* Effect.tryPromise({
            try: () => bounded.formData(),
            catch: (cause) =>
                new UploadError({ reason: isBodyTooLarge(cause) ? "TooLarge" : "InvalidImage" }),
        });

        const file = firstFile(form);

        if (Option.isNone(file)) return yield* new UploadError({ reason: "InvalidImage" });

        return file.value.stream();
    });
}

export function uploadRoute(
    request: Request,
    token: Redacted.Redacted<string>,
): Effect.Effect<Response, never, UploadService> {
    return Effect.gen(function* () {
        if (!isAuthorized(request, token))
            return errorResponse(401, "unauthorized", "A valid bearer token is required.");

        if (Number(request.headers.get("content-length") ?? "0") > MAX_UPLOAD_REQUEST_BYTES)
            return yield* new UploadError({ reason: "TooLarge" });

        const tag = Schema.decodeUnknownOption(PhotoTag)(
            new URL(request.url).searchParams.get("tag") ?? "cats",
        );

        if (Option.isNone(tag))
            return errorResponse(400, "invalid_tag", 'tag must be "cats" or "life".');

        const uploads = yield* UploadService;
        const body = yield* readUploadBody(request);
        const stored = yield* uploads.upload(tag.value, body);

        return jsonResponse(201, stored);
    }).pipe(
        Effect.catchTag("Upload.Error", (error) => {
            const { status, code, message } = UPLOAD_FAILURES[error.reason];

            return Effect.succeed(errorResponse(status, code, message));
        }),
    );
}
