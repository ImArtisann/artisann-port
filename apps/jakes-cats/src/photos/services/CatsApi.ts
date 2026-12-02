import { CatsApiFailure } from "#domain/ApiFailure";
import {
    CommentResult,
    LikeResult,
    PhotoDetail,
    SERVER_FAILURE_MESSAGES,
    ServerFailureMessage,
    type CommentInput,
    type LikeInput,
    type PhotoId,
} from "#domain/Contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

/** A refusal's body; only an approved phrase decodes, so any other message stays hidden. */
const FailureBody = Schema.Struct({ message: ServerFailureMessage });

const unavailable = () => new CatsApiFailure({ status: 0, message: "Request unavailable" });

/** A refused call, with the server's approved phrase, else `fallback`. */
const refused = (fallback: string) => (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(FailureBody)(response).pipe(
        Effect.option,
        Effect.flatMap((body) =>
            Effect.fail(
                new CatsApiFailure({
                    status: response.status,
                    message: Option.match(body, {
                        onNone: () => fallback,
                        onSome: ({ message }) => message,
                    }),
                }),
            ),
        ),
    );

/** The failure for any status a call doesn't expect; a rate limit says so even without a body. */
export const refusal = HttpClientResponse.matchStatus({
    429: refused(SERVER_FAILURE_MESSAGES.rateLimited),
    orElse: refused("Request unavailable"),
});

/** A success body decoded with its contract; a body that doesn't decode is unavailable. */
export const contractBody =
    <A>(contract: Schema.Codec<A, unknown>) =>
    (response: HttpClientResponse.HttpClientResponse) =>
        HttpClientResponse.schemaBodyJson(contract)(response).pipe(Effect.mapError(unavailable));

/**
 * Sends one call to the Cats JSON API under `/api` and classifies its response with `answer`. No
 * response within 15 seconds is unavailable.
 */
export const callCatsApi = <A>(
    http: HttpClient.HttpClient,
    request: HttpClientRequest.HttpClientRequest,
    answer: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, CatsApiFailure>,
) =>
    http
        .pipe(HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")))
        .execute(request)
        .pipe(
            Effect.mapError(unavailable),
            Effect.flatMap(answer),
            Effect.timeoutOrElse({
                duration: "15 seconds",
                orElse: () => Effect.fail(unavailable()),
            }),
        );

/** A call answered with `contract` on a 2xx status and refused otherwise. */
const expecting =
    <A>(contract: Schema.Codec<A, unknown>) =>
    (response: HttpClientResponse.HttpClientResponse) =>
        HttpClientResponse.matchStatus(response, {
            "2xx": contractBody(contract),
            orElse: refusal,
        });

/**
 * The Cats JSON API calls the root's commands share. It needs only an `HttpClient`, which the
 * entry module provides: `FetchHttpClient` in the browser, the `CATS` binding in the Worker, and
 * a fake in tests.
 */
export class CatsApi extends Context.Service<
    CatsApi,
    {
        readonly photo: (id: PhotoId) => Effect.Effect<PhotoDetail, CatsApiFailure>;
        readonly heart: (input: LikeInput) => Effect.Effect<LikeResult, CatsApiFailure>;
        readonly comment: (input: CommentInput) => Effect.Effect<CommentResult, CatsApiFailure>;
    }
>()("cats/CatsApi", {
    make: Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient;

        const post = <A>(
            path: string,
            body: LikeInput | CommentInput,
            contract: Schema.Codec<A, unknown>,
        ) =>
            HttpClientRequest.bodyJson(HttpClientRequest.post(path), body).pipe(
                Effect.mapError(unavailable),
                Effect.flatMap((request) => callCatsApi(http, request, expecting(contract))),
            );

        return {
            photo: (id) =>
                callCatsApi(
                    http,
                    HttpClientRequest.get(`/photo/${encodeURIComponent(id)}`),
                    expecting(PhotoDetail),
                ).pipe(Effect.withSpan("CatsApi.photo")),
            heart: (input) =>
                post("/hearts", input, LikeResult).pipe(Effect.withSpan("CatsApi.heart")),
            comment: (input) =>
                post("/comments", input, CommentResult).pipe(Effect.withSpan("CatsApi.comment")),
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}
