import type { Cache } from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";
import {
    PhotoOperationId,
    PhotoWriter,
} from "@artisann-port/portfolio-domain/photo/photo-operation";
import {
    ApiUnavailable,
    ContentWriteError,
    NoteSubmissionError,
    WriterUnauthorized,
} from "./api-errors.ts";
import { CmsContentService } from "./cms-service.ts";
import { ContentWriterAction, CONTENT_WRITER_BODY_BYTES_MAX } from "./content-writer.ts";
import { PortfolioMigration } from "./content-migration-service.ts";
import { ContentMigrationFailure } from "./content-migration-source.ts";
import { GithubService } from "./github.ts";
import { HttpRequestFailure, readJsonRequest, readRequestBody } from "./http-body.ts";
import { NotesService, originAllowed } from "./notes-service.ts";
import { RawNoteSubmission, type NoteSubmissionAccepted } from "./notes.ts";
import { PhotoMutationError } from "./photo-domain-service.ts";
import { PhotosService, PhotoReconciliationRequest } from "./photos-service.ts";
import { PhotoTag } from "./photos.ts";
import { PortfolioEnvironment } from "./portfolio-bindings.ts";
import { PresenceService } from "./presence-service.ts";
import { PresenceSnapshot } from "./schema.ts";
import { projectImageCache } from "./project-image-cache.ts";
import { projectPreviewResponse } from "./project-preview.ts";
import { WeatherService } from "./weather-service.ts";

declare const caches: { readonly default: Pick<Cache, "match" | "put"> };

export const publicCorsHeaders = {
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, traceparent, tracestate, x-domain-subscription",
};

type HttpFailure =
    | HttpRequestFailure
    | ApiUnavailable
    | ContentWriteError
    | NoteSubmissionError
    | WriterUnauthorized
    | PhotoMutationError
    | ContentMigrationFailure;

export function jsonResponse(
    data: Schema.Json,
    status = 200,
    headers: Readonly<Record<string, string>> = publicCorsHeaders,
): Response {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            ...headers,
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
        },
    });
}

function photoMutationStatus(reason: PhotoMutationError["reason"]): number {
    return Match.value(reason).pipe(
        Match.when("Unauthorized", () => 401),
        Match.when("TooLarge", () => 413),
        Match.whenOr("InvalidKey", "InvalidImage", () => 400),
        Match.whenOr("Collision", "OperationConflict", () => 409),
        Match.orElse(() => 503),
    );
}

export function errorResponse(error: HttpFailure): Response {
    return Match.valueTags(error, {
        HttpRequestFailure: (failure) =>
            jsonResponse(Struct.pick(failure, ["_tag", "code"]), failure.status),
        ApiUnavailable: (failure) => jsonResponse(Struct.pick(failure, ["_tag", "operation"]), 503),
        WriterUnauthorized: (failure) =>
            jsonResponse(Struct.pick(failure, ["_tag"]), 401, { "cache-control": "no-store" }),
        ContentWriteError: (failure) =>
            jsonResponse(
                Struct.pick(failure, ["_tag", "kind"]),
                Match.value(failure.kind).pipe(
                    Match.when("conflict", () => 409),
                    Match.when("unavailable", () => 503),
                    Match.orElse(() => 422),
                ),
                { "cache-control": "no-store" },
            ),
        NoteSubmissionError: (failure) =>
            jsonResponse(
                Struct.pick(failure, ["_tag", "reason"]),
                Match.value(failure.reason).pipe(
                    Match.when("invalid", () => 400),
                    Match.when("forbidden", () => 403),
                    Match.when("throttled", () => 429),
                    Match.orElse(() => 503),
                ),
                { "cache-control": "no-store" },
            ),
        PhotoMutationError: (failure) =>
            jsonResponse(
                Struct.pick(failure, ["_tag", "reason", "outcome"]),
                photoMutationStatus(failure.reason),
                { "cache-control": "no-store" },
            ),
        ContentMigrationFailure: (failure) =>
            jsonResponse(
                Struct.pick(failure, ["_tag", "reason"]),
                Match.value(failure.reason).pipe(
                    Match.when("unavailable", () => 503),
                    Match.when("invalid", () => 400),
                    Match.orElse(() => 409),
                ),
                { "cache-control": "no-store" },
            ),
    });
}

const commandId = Schema.NonEmptyString.check(Schema.isMaxLength(128));

const MigrationPrepare = Schema.Struct({
    epoch: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
});

const MigrationPage = Schema.Struct({
    take: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});

const MigrationExport = Schema.Struct({
    after: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    take: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});

function parameter<A, I>(schema: Schema.Codec<A, I>, input: Schema.Json) {
    return Schema.decodeUnknownEffect(schema)(input).pipe(
        Effect.tapError((error) => Effect.logWarning("Portfolio.parameter failed", error._tag)),
        Effect.mapError(() => new HttpRequestFailure({ status: 400, code: "InvalidRequest" })),
    );
}

/** Bearer-gated paths: never preflighted and never answered with public CORS headers. */
const isPrivatePath = (path: string) =>
    path.startsWith("/api/writer/") || path.startsWith("/api/migration/");

const noteCorsHeaders = (request: Request) => ({
    ...publicCorsHeaders,
    "access-control-allow-origin": request.headers.get("origin") ?? "",
    vary: "Origin",
});

const RECOGNIZED_PATHS = [
    "/api/content",
    "/api/photos",
    "/api/github",
    "/api/weather",
    "/api/notes",
    "/api/writer/content",
    "/api/writer/presence",
    "/api/writer/photos",
    "/api/writer/photos/reconcile",
];

/** Rejects a private request without the writer token, or a note from a disallowed origin. */
const admitRequest = Effect.fn("Portfolio.admit")(function* (request: Request, path: string) {
    const env = yield* PortfolioEnvironment;
    const origin = request.headers.get("origin");

    if (
        isPrivatePath(path) &&
        (env.CONTENT_WRITER_TOKEN.length === 0 ||
            request.headers.get("authorization") !== `Bearer ${env.CONTENT_WRITER_TOKEN}`)
    )
        return yield* new WriterUnauthorized();

    if (path === "/api/notes" && (origin === null || !originAllowed(origin, env.WEBSITE_ORIGIN)))
        return yield* new NoteSubmissionError({ reason: "forbidden" });
});

const readContent = Effect.fn("Portfolio.readContent")(function* () {
    return jsonResponse(yield* (yield* CmsContentService).get);
});

const listPhotos = Effect.fn("Portfolio.listPhotos")(function* (url: URL) {
    const photos = yield* PhotosService;
    const tag = yield* parameter(PhotoTag, url.searchParams.get("tag"));
    const cursor = url.searchParams.get("cursor");

    if (cursor !== null && cursor.length > 4096)
        return yield* new HttpRequestFailure({ status: 400, code: "InvalidRequest" });

    return jsonResponse(yield* photos.listPage(tag, cursor ?? undefined));
});

const readGithub = Effect.fn("Portfolio.readGithub")(function* () {
    return jsonResponse(yield* (yield* GithubService).get);
});

const readWeather = Effect.fn("Portfolio.readWeather")(function* () {
    return jsonResponse(yield* (yield* WeatherService).get);
});

const submitNote = Effect.fn("Portfolio.submitNote")(function* (request: Request) {
    const cms = yield* CmsContentService;

    const input = yield* readJsonRequest(
        request,
        RawNoteSubmission.annotate({ parseOptions: { onExcessProperty: "error" } }),
        8 * 1024,
    );

    const reviewFailure = () => new NoteSubmissionError({ reason: "unavailable" });

    // The composer retries with the same id; a recorded review means the note is already
    // delivered, so answer as accepted instead of posting a second review message.
    if (yield* cms.reviewQueued(input.id).pipe(Effect.mapError(reviewFailure)))
        return jsonResponse(
            { status: "pending", id: input.id } satisfies NoteSubmissionAccepted,
            200,
            noteCorsHeaders(request),
        );

    const submitted = yield* (yield* NotesService).submit(input, {
        origin: Option.fromNullOr(request.headers.get("origin")),
        ip: Option.fromNullOr(request.headers.get("cf-connecting-ip")),
    });

    yield* cms.recordReview(submitted.id).pipe(Effect.mapError(reviewFailure));

    return jsonResponse(submitted, 200, noteCorsHeaders(request));
});

const readWriterContent = Effect.fn("Portfolio.readWriterContent")(function* () {
    return jsonResponse(yield* (yield* CmsContentService).readState, 200, {
        "cache-control": "no-store",
    });
});

const applyWriterContent = Effect.fn("Portfolio.applyWriterContent")(function* (request: Request) {
    const cms = yield* CmsContentService;
    const id = yield* parameter(commandId, request.headers.get("x-command-id"));

    const action = yield* readJsonRequest(
        request,
        ContentWriterAction,
        CONTENT_WRITER_BODY_BYTES_MAX,
    );

    return jsonResponse(yield* cms.apply(action, id), 200, { "cache-control": "no-store" });
});

const readPresence = Effect.fn("Portfolio.readPresence")(function* () {
    return jsonResponse(yield* (yield* PresenceService).get, 200, {
        "cache-control": "no-store",
    });
});

const publishPresence = Effect.fn("Portfolio.publishPresence")(function* (request: Request) {
    const snapshot = yield* readJsonRequest(request, PresenceSnapshot, 16 * 1024);

    return jsonResponse(yield* (yield* PresenceService).publish(snapshot), 200, {
        "cache-control": "no-store",
    });
});

const reconcilePhoto = Effect.fn("Portfolio.reconcilePhoto")(function* (request: Request) {
    const input = yield* readJsonRequest(request, PhotoReconciliationRequest, 8 * 1024);

    return jsonResponse(
        yield* (yield* PhotosService).reconcile({ ...input, actor: "owner" }),
        200,
        { "cache-control": "no-store" },
    );
});

/** The operation ID, writer, and key every photo mutation carries, checked in that order. */
const photoMutationTarget = Effect.fn("Portfolio.photoMutationTarget")(function* (
    request: Request,
    url: URL,
) {
    const id = yield* parameter(PhotoOperationId, request.headers.get("x-photo-operation-id"));
    const actor = yield* parameter(PhotoWriter, request.headers.get("x-photo-writer") ?? "owner");

    return { id, actor, key: url.searchParams.get("key") ?? "" };
});

const deletePhoto = Effect.fn("Portfolio.deletePhoto")(function* (request: Request, url: URL) {
    const photos = yield* PhotosService;
    const { id, actor, key } = yield* photoMutationTarget(request, url);
    const etag = request.headers.get("if-match");
    const expectedUpload = request.headers.get("x-photo-expected-operation-id");

    return jsonResponse(
        yield* photos.delete({
            key,
            operationId: id,
            actor,
            expectedEtag: etag ?? undefined,
            expectedUploadOperationId:
                expectedUpload === null
                    ? undefined
                    : yield* parameter(PhotoOperationId, expectedUpload),
        }),
        200,
        { "cache-control": "no-store" },
    );
});

const uploadPhoto = Effect.fn("Portfolio.uploadPhoto")(function* (request: Request, url: URL) {
    const photos = yield* PhotosService;
    const { id, actor, key } = yield* photoMutationTarget(request, url);
    const tag = yield* parameter(PhotoTag, url.searchParams.get("tag"));
    const bytes = yield* readRequestBody(request, 32 * 1024 * 1024);

    const receipt = yield* photos.upload({
        key,
        tag,
        bytes,
        operationId: id,
        actor,
        mode: request.headers.get("if-none-match") === "*" ? "create-only" : "replace",
    });

    return jsonResponse(receipt, 201, { "cache-control": "no-store" });
});

const migrationStatus = Effect.fn("Portfolio.migrationStatus")(function* () {
    return jsonResponse(yield* (yield* PortfolioMigration).status, 200, {
        "cache-control": "no-store",
    });
});

const prepareMigration = Effect.fn("Portfolio.prepareMigration")(function* (request: Request) {
    const migration = yield* PortfolioMigration;
    const input = yield* readJsonRequest(request, MigrationPrepare, 8 * 1024);

    return jsonResponse(yield* migration.prepare(input.epoch), 200, {
        "cache-control": "no-store",
    });
});

const importMigrationPage = Effect.fn("Portfolio.importMigrationPage")(function* (
    request: Request,
) {
    const migration = yield* PortfolioMigration;
    const input = yield* readJsonRequest(request, MigrationPage, 8 * 1024);

    return jsonResponse(yield* migration.importPage(input.take ?? 100), 200, {
        "cache-control": "no-store",
    });
});

const exportMigrationPage = Effect.fn("Portfolio.exportMigrationPage")(function* (
    request: Request,
) {
    const migration = yield* PortfolioMigration;
    const input = yield* readJsonRequest(request, MigrationExport, 8 * 1024);

    return jsonResponse(yield* migration.exportPage(input.after, input.take), 200, {
        "cache-control": "no-store",
    });
});

const handoffMigration = Effect.fn("Portfolio.handoffMigration")(function* () {
    const state = yield* (yield* PortfolioMigration).handoff;

    return jsonResponse(state, state.target.publishedRevision < state.target.revision ? 202 : 200, {
        "cache-control": "no-store",
    });
});

/** Requests no exact route claims: migration method errors, project previews, 405, or 404. */
const unrouted = Effect.fn("Portfolio.unrouted")(function* (request: Request, path: string) {
    if (path.startsWith("/api/migration/") && request.method !== "POST")
        return new Response(null, { status: 405, headers: { "cache-control": "no-store" } });

    // The preview handler owns its method contract: GET, HEAD, otherwise 405.
    if (path.startsWith("/projects/"))
        return yield* projectPreviewResponse(
            request,
            projectImageCache(caches.default),
            yield* (yield* CmsContentService).get,
        ).pipe(
            Effect.tapError((error) =>
                Effect.logWarning("ProjectPreview.respond failed", error._tag),
            ),
            Effect.mapError(() => new ApiUnavailable({ operation: "projects.og-image" })),
        );

    return new Response(null, {
        status: RECOGNIZED_PATHS.includes(path) ? 405 : 404,
        headers: { "cache-control": "no-store" },
    });
});

const routeRequest = (request: Request, url: URL) =>
    Match.value(`${request.method} ${url.pathname}`).pipe(
        Match.when("GET /api/content", () => readContent()),
        Match.when("GET /api/photos", () => listPhotos(url)),
        Match.when("GET /api/github", () => readGithub()),
        Match.when("GET /api/weather", () => readWeather()),
        Match.when("POST /api/notes", () => submitNote(request)),
        Match.when("GET /api/writer/content", () => readWriterContent()),
        Match.when("POST /api/writer/content", () => applyWriterContent(request)),
        Match.when("GET /api/writer/presence", () => readPresence()),
        Match.when("POST /api/writer/presence", () => publishPresence(request)),
        Match.when("POST /api/writer/photos/reconcile", () => reconcilePhoto(request)),
        Match.when("POST /api/writer/photos", () => uploadPhoto(request, url)),
        Match.when("DELETE /api/writer/photos", () => deletePhoto(request, url)),
        Match.when("GET /api/migration/status", () => migrationStatus()),
        Match.when("POST /api/migration/prepare", () => prepareMigration(request)),
        Match.when("POST /api/migration/import", () => importMigrationPage(request)),
        Match.when("POST /api/migration/export", () => exportMigrationPage(request)),
        Match.when("POST /api/migration/handoff", () => handoffMigration()),
        Match.orElse(() => unrouted(request, url.pathname)),
    );

export const handlePortfolioHttp = Effect.fn("Portfolio.http")(
    function* (request: Request) {
        const url = new URL(request.url);

        yield* admitRequest(request, url.pathname);

        if (request.method === "OPTIONS" && !isPrivatePath(url.pathname)) {
            return new Response(null, {
                status: 204,
                headers:
                    url.pathname === "/api/notes" ? noteCorsHeaders(request) : publicCorsHeaders,
            });
        }

        return yield* routeRequest(request, url);
    },
    (effect, request) =>
        Effect.gen(function* () {
            const env = yield* PortfolioEnvironment;

            const response = yield* effect.pipe(
                Effect.tapDefect(() => Effect.logError("Portfolio HTTP request failed")),
                Effect.catchDefect(() => Effect.fail(new ApiUnavailable({ operation: "request" }))),
                Effect.match({ onFailure: errorResponse, onSuccess: (result) => result }),
            );

            const path = new URL(request.url).pathname;

            if (isPrivatePath(path)) {
                response.headers.delete("access-control-allow-origin");
                response.headers.delete("access-control-allow-methods");
                response.headers.delete("access-control-allow-headers");
            }

            const origin = request.headers.get("origin");

            if (
                path === "/api/notes" &&
                origin !== null &&
                originAllowed(origin, env.WEBSITE_ORIGIN)
            ) {
                response.headers.set("access-control-allow-origin", origin);
                response.headers.set("vary", "Origin");
            }

            return response;
        }),
);
