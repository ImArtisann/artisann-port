import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
    CommentInput,
    LikeInput,
    SERVER_FAILURE_MESSAGES,
    type ServerFailureMessage,
} from "#domain/Contracts";
import { isAuthorized } from "./auth.ts";
import { capRequestBody } from "./body-limit.ts";
import { DeckService } from "./deck-service.ts";
import { HeartService, type HeartError } from "./heart-service.ts";
import {
    MigrationPhase,
    MigrationService,
    type MigrationError,
    type MigrationOperations,
} from "./migration-service.ts";
import { uploadRoute } from "./upload-route.ts";
import { clientKey, readOrMintVisitor, type Requester, type VisitorId } from "./visitor.ts";

export function jsonResponse(body: Schema.Json, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
}

const failed = (message: ServerFailureMessage, status = 503) => jsonResponse({ message }, status);

const heartMessages = {
    InvalidKey: SERVER_FAILURE_MESSAGES.unknownPhoto,
    NotFound: SERVER_FAILURE_MESSAGES.unknownPhoto,
    RateLimited: SERVER_FAILURE_MESSAGES.rateLimited,
    Unavailable: SERVER_FAILURE_MESSAGES.heartsUnavailable,
    EmptyComment: SERVER_FAILURE_MESSAGES.emptyComment,
    CommentTooLong: SERVER_FAILURE_MESSAGES.commentTooLong,
    Filtered: SERVER_FAILURE_MESSAGES.notAllowed,
} satisfies Record<HeartError["reason"], ServerFailureMessage>;

const commentMessages = {
    ...heartMessages,
    Unavailable: SERVER_FAILURE_MESSAGES.commentsUnavailable,
    Filtered: SERVER_FAILURE_MESSAGES.commentNotAllowed,
};

const heartStatuses = {
    InvalidKey: 404,
    NotFound: 404,
    RateLimited: 429,
    Unavailable: 503,
    EmptyComment: 400,
    CommentTooLong: 400,
    Filtered: 400,
} satisfies Record<HeartError["reason"], number>;

/** Storage that is unavailable may recover; every other refusal conflicts with the state. */
const migrationStatuses = {
    Unavailable: 503,
    NotPrepared: 409,
    WrongMode: 409,
    BaselineIncomplete: 409,
    NotConverged: 409,
    InvalidSource: 409,
} satisfies Record<MigrationError["reason"], number>;

const MigrationInput = Schema.Struct({
    phase: MigrationPhase,
    take: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});

const MigrationExportInput = Schema.Struct({
    phase: MigrationPhase,
    after: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    take: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    through: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

/** The migration operations, named by the path segment after `/api/migration/`. */
const MigrationOperation = Schema.Literals([
    "status",
    "prepare",
    "fence",
    "handoff",
    "abort",
    "import",
    "export",
]);

/** A JSON body that is too large, unreadable, or not the route's input. */
class InvalidBody extends Schema.TaggedError<InvalidBody, { readonly brand: unique symbol }>()(
    "Cats.InvalidBody",
    { cause: Schema.Defect() },
) {}

const notFound = () => jsonResponse({ error: { code: "not_found" } }, 404);

const decodeBody = <S extends Schema.Top>(request: Request, schema: S) =>
    Effect.tryPromise({
        try: () => capRequestBody(request, 4096).json(),
        catch: (cause) => new InvalidBody({ cause }),
    }).pipe(
        Effect.flatMap((body) =>
            Schema.decodeUnknownEffect(schema)(body).pipe(
                Effect.mapError((cause) => new InvalidBody({ cause })),
            ),
        ),
    );

/** The method an authorized migration operation answers, and its answer. */
interface MigrationEndpoint {
    readonly method: "GET" | "POST";
    readonly answer: Effect.Effect<Schema.Json, InvalidBody | MigrationError>;
}

const migrationEndpoints = (
    migration: MigrationOperations,
    request: Request,
): Record<typeof MigrationOperation.Type, MigrationEndpoint> => ({
    status: { method: "GET", answer: migration.status },
    prepare: { method: "POST", answer: migration.prepare },
    fence: { method: "POST", answer: migration.fence },
    handoff: { method: "POST", answer: migration.handoff },
    abort: { method: "POST", answer: migration.abort },
    import: {
        method: "POST",
        answer: Effect.flatMap(decodeBody(request, MigrationInput), (input) =>
            migration.importPage(input.phase, input.take),
        ),
    },
    export: {
        method: "POST",
        answer: Effect.flatMap(decodeBody(request, MigrationExportInput), (input) =>
            migration.exportPage(input.phase, input.after, input.take, input.through),
        ),
    },
});

const migrationRoute = Effect.fn("Cats.http.migration")(function* (
    request: Request,
    token: Redacted.Redacted<string>,
    operation: Option.Option<typeof MigrationOperation.Type>,
) {
    if (!isAuthorized(request, token))
        return jsonResponse(
            {
                error: {
                    code: "unauthorized",
                    message: "A valid bearer token is required.",
                },
            },
            401,
        );
    const migration = yield* MigrationService;

    const endpoint = Option.filter(
        Option.map(operation, (named) => migrationEndpoints(migration, request)[named]),
        ({ method }) => method === request.method,
    );

    if (Option.isNone(endpoint))
        return request.method === "POST"
            ? notFound()
            : jsonResponse({ error: { code: "method_not_allowed" } }, 405);

    // A refusal names only its reason.
    return yield* endpoint.value.answer.pipe(
        Effect.map((body) => jsonResponse(body)),
        Effect.catchTags({
            "Cats.InvalidBody": () =>
                Effect.succeed(failed(SERVER_FAILURE_MESSAGES.notAllowed, 400)),
            "Cats.MigrationError": (error) =>
                Effect.succeed(
                    jsonResponse(
                        { error: { code: error.reason } },
                        migrationStatuses[error.reason],
                    ),
                ),
        }),
    );
});

const readRoute = Effect.fn("Cats.http.read")(function* (path: string, visitorId: VisitorId) {
    const deck = yield* DeckService;

    if (path === "/api/deck")
        return yield* deck.shuffled(visitorId).pipe(
            Effect.match({
                onSuccess: (payload) => jsonResponse(payload),
                onFailure: () => failed(SERVER_FAILURE_MESSAGES.deckUnavailable),
            }),
        );

    if (path === "/api/top")
        return yield* deck.leaderboard(visitorId).pipe(
            Effect.match({
                onSuccess: (payload) => jsonResponse(payload),
                onFailure: () => failed(SERVER_FAILURE_MESSAGES.leaderboardUnavailable),
            }),
        );

    if (path.startsWith("/api/photo/"))
        return yield* deck.detail(path.slice("/api/photo/".length), visitorId).pipe(
            Effect.match({
                onSuccess: (payload) => jsonResponse(payload),
                onFailure: (error) =>
                    Match.valueTags(error, {
                        "Deck.PhotoNotFound": () =>
                            failed(SERVER_FAILURE_MESSAGES.unknownPhoto, 404),
                        "Deck.Error": () => failed(SERVER_FAILURE_MESSAGES.photoUnavailable, 503),
                    }),
            }),
        );

    return notFound();
});

const heartRoute = Effect.fn("Cats.http.heart")(function* (request: Request, requester: Requester) {
    const heart = yield* HeartService;

    return yield* decodeBody(request, LikeInput).pipe(
        Effect.flatMap((input) => heart.heart(input, requester)),
        Effect.match({
            onSuccess: (payload) => jsonResponse(payload),
            onFailure: (error) =>
                Match.valueTags(error, {
                    "Cats.InvalidBody": () => failed(SERVER_FAILURE_MESSAGES.notAllowed, 400),
                    "Heart.Error": ({ reason }) =>
                        failed(heartMessages[reason], heartStatuses[reason]),
                }),
        }),
    );
});

const commentRoute = Effect.fn("Cats.http.comment")(function* (
    request: Request,
    requester: Requester,
) {
    const heart = yield* HeartService;

    return yield* decodeBody(request, CommentInput).pipe(
        Effect.flatMap((input) => heart.comment(input, requester)),
        Effect.match({
            onSuccess: (payload) => jsonResponse(payload),
            onFailure: (error) =>
                Match.valueTags(error, {
                    "Cats.InvalidBody": () =>
                        failed(SERVER_FAILURE_MESSAGES.commentNotAllowed, 400),
                    "Heart.Error": ({ reason }) =>
                        failed(commentMessages[reason], heartStatuses[reason]),
                }),
        }),
    );
});

const route = Effect.fn("Cats.http.route")(function* (
    request: Request,
    token: Redacted.Redacted<string>,
    path: string,
    requester: Requester,
) {
    if (path === "/api/photos") {
        if (request.method === "POST") return yield* uploadRoute(request, token);

        return new Response(
            JSON.stringify({
                error: { code: "method_not_allowed", message: "Upload with POST." },
            }),
            {
                status: 405,
                headers: {
                    allow: "POST",
                    "content-type": "application/json",
                    "cache-control": "no-store",
                },
            },
        );
    }

    if (path.startsWith("/api/migration/"))
        return yield* migrationRoute(
            request,
            token,
            Schema.decodeUnknownOption(MigrationOperation)(path.slice("/api/migration/".length)),
        );

    if (request.method === "GET") return yield* readRoute(path, requester.visitorId);

    if (request.method !== "POST") return notFound();

    if (path === "/api/hearts") return yield* heartRoute(request, requester);

    if (path === "/api/comments") return yield* commentRoute(request, requester);

    return notFound();
});

export const handleCatsRequest = Effect.fn("Cats.http")(function* (
    request: Request,
    token: Redacted.Redacted<string>,
) {
    const visitor = readOrMintVisitor(request);

    const response = yield* route(request, token, new URL(request.url).pathname, {
        visitorId: visitor.id,
        client: clientKey(request),
    });

    if (Option.isSome(visitor.cookie)) {
        response.headers.append("set-cookie", visitor.cookie.value);
    }

    return response;
});
