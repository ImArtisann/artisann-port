import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import type * as HttpMethod from "effect/http/HttpMethod";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
    CommentInput,
    LikeInput,
    PhotoId,
    SERVER_FAILURE_MESSAGES,
    type ServerFailureMessage,
} from "#domain/Contracts";
import { isAuthorized } from "./auth.ts";
import { capRequestBody } from "./body-limit.ts";
import { DeckService, PhotoNotFound } from "./deck-service.ts";
import { HeartService, type HeartError } from "./heart-service.ts";
import { jsonResponse } from "./json-response.ts";
import {
    MIGRATION_REFUSAL_STATUS,
    MigrationExportRequest,
    MigrationImportRequest,
    MigrationService,
    type MigrationError,
} from "./migration-service.ts";
import { uploadRoute } from "./upload-route.ts";
import { clientKey, readOrMintVisitor, type Requester, type VisitorId } from "./visitor.ts";

const heartMessages = {
    InvalidKey: SERVER_FAILURE_MESSAGES.unknownPhoto,
    NotFound: SERVER_FAILURE_MESSAGES.unknownPhoto,
    RateLimited: SERVER_FAILURE_MESSAGES.rateLimited,
    Unavailable: SERVER_FAILURE_MESSAGES.heartsUnavailable,
    EmptyComment: SERVER_FAILURE_MESSAGES.emptyComment,
    CommentTooLong: SERVER_FAILURE_MESSAGES.commentTooLong,
    Filtered: SERVER_FAILURE_MESSAGES.notAllowed,
} satisfies Record<HeartError["reason"], ServerFailureMessage>;

const heartStatuses = {
    InvalidKey: 404,
    NotFound: 404,
    RateLimited: 429,
    Unavailable: 503,
    EmptyComment: 400,
    CommentTooLong: 400,
    Filtered: 400,
} satisfies Record<HeartError["reason"], number>;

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

/**
 * The HTTP protocol encoder every API route answers through: a success is its JSON body,
 * and a refusal is serialized into the status response `encodeRefusal` gives it.
 */
const toHttpAnswer =
    <E>(encodeRefusal: (refusal: E) => Response) =>
    <A extends Schema.Json, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<Response, never, R> =>
        Effect.match(effect, {
            onSuccess: (payload) => jsonResponse(payload),
            onFailure: encodeRefusal,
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

    const endpoints: Record<
        typeof MigrationOperation.Type,
        {
            readonly method: HttpMethod.HttpMethod;
            readonly answer: Effect.Effect<Schema.Json, InvalidBody | MigrationError>;
        }
    > = {
        status: { method: "GET", answer: migration.status },
        prepare: { method: "POST", answer: migration.prepare },
        fence: { method: "POST", answer: migration.fence },
        handoff: { method: "POST", answer: migration.handoff },
        abort: { method: "POST", answer: migration.abort },
        import: {
            method: "POST",
            answer: Effect.flatMap(
                decodeBody(request, MigrationImportRequest),
                migration.importPage,
            ),
        },
        export: {
            method: "POST",
            answer: Effect.flatMap(
                decodeBody(request, MigrationExportRequest),
                migration.exportPage,
            ),
        },
    };

    const endpoint = Option.filter(
        Option.map(operation, (named) => endpoints[named]),
        ({ method }) => method === request.method,
    );

    if (Option.isNone(endpoint))
        return request.method === "POST"
            ? jsonResponse({ error: { code: "not_found" } }, 404)
            : jsonResponse({ error: { code: "method_not_allowed" } }, 405);

    return yield* endpoint.value.answer.pipe(
        toHttpAnswer((refusal) =>
            Match.valueTags(refusal, {
                "Cats.InvalidBody": () =>
                    jsonResponse({ message: SERVER_FAILURE_MESSAGES.notAllowed }, 400),
                "Cats.MigrationError": ({ reason }) =>
                    jsonResponse({ error: { code: reason } }, MIGRATION_REFUSAL_STATUS[reason]),
            }),
        ),
    );
});

const readRoute = Effect.fn("Cats.http.read")(function* (path: string, visitorId: VisitorId) {
    const deck = yield* DeckService;

    if (path === "/api/deck")
        return yield* deck
            .shuffled(visitorId)
            .pipe(
                toHttpAnswer(() =>
                    jsonResponse({ message: SERVER_FAILURE_MESSAGES.deckUnavailable }, 503),
                ),
            );

    if (path === "/api/top")
        return yield* deck
            .leaderboard(visitorId)
            .pipe(
                toHttpAnswer(() =>
                    jsonResponse({ message: SERVER_FAILURE_MESSAGES.leaderboardUnavailable }, 503),
                ),
            );

    if (path.startsWith("/api/photo/")) {
        const requested = path.slice("/api/photo/".length);

        return yield* Schema.decodeEffect(PhotoId)(requested).pipe(
            Effect.mapError((cause) => new PhotoNotFound({ id: requested, cause })),
            Effect.flatMap((id) => deck.detail(id, visitorId)),
            toHttpAnswer((refusal) =>
                Match.valueTags(refusal, {
                    "Deck.PhotoNotFound": () =>
                        jsonResponse({ message: SERVER_FAILURE_MESSAGES.unknownPhoto }, 404),
                    "Deck.Error": () =>
                        jsonResponse({ message: SERVER_FAILURE_MESSAGES.photoUnavailable }, 503),
                }),
            ),
        );
    }

    return jsonResponse({ error: { code: "not_found" } }, 404);
});

/** Hearts and comments refuse in the same ways; only the messages a visitor sees differ. */
const encodeHeartRefusal =
    (
        invalidBody: ServerFailureMessage,
        messages: Record<HeartError["reason"], ServerFailureMessage>,
    ) =>
    (refusal: InvalidBody | HeartError) =>
        Match.valueTags(refusal, {
            "Cats.InvalidBody": () => jsonResponse({ message: invalidBody }, 400),
            "Heart.Error": ({ reason }) =>
                jsonResponse({ message: messages[reason] }, heartStatuses[reason]),
        });

const heartRoute = Effect.fn("Cats.http.heart")(function* (request: Request, requester: Requester) {
    const heart = yield* HeartService;

    return yield* decodeBody(request, LikeInput).pipe(
        Effect.flatMap((input) => heart.heart(input, requester)),
        toHttpAnswer(encodeHeartRefusal(SERVER_FAILURE_MESSAGES.notAllowed, heartMessages)),
    );
});

const commentRoute = Effect.fn("Cats.http.comment")(function* (
    request: Request,
    requester: Requester,
) {
    const heart = yield* HeartService;

    return yield* decodeBody(request, CommentInput).pipe(
        Effect.flatMap((input) => heart.comment(input, requester)),
        toHttpAnswer(
            encodeHeartRefusal(SERVER_FAILURE_MESSAGES.commentNotAllowed, {
                ...heartMessages,
                Unavailable: SERVER_FAILURE_MESSAGES.commentsUnavailable,
                Filtered: SERVER_FAILURE_MESSAGES.commentNotAllowed,
            }),
        ),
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

    if (request.method === "POST" && path === "/api/hearts")
        return yield* heartRoute(request, requester);

    if (request.method === "POST" && path === "/api/comments")
        return yield* commentRoute(request, requester);

    return jsonResponse({ error: { code: "not_found" } }, 404);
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
