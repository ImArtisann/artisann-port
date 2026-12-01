import { CatsApiFailure } from "#domain/ApiFailure";
import {
    CommentResult,
    DeckPayload,
    LeaderboardPayload,
    LikeResult,
    PhotoDetail,
    isServerFailureMessage,
    type CommentInput,
    type LikeInput,
} from "#domain/Contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const FailureBody = Schema.Struct({ message: Schema.String });

const unavailable = () => new CatsApiFailure({ status: 0, message: "Request unavailable" });

/** The phrase a refused call may show: an approved server phrase, or a fixed fallback. */
const refusal = (status: number, body: Option.Option<typeof FailureBody.Type>) =>
    Option.match(
        Option.filter(body, ({ message }) => isServerFailureMessage(message)),
        {
            onNone: () => (status === 429 ? "Rate limited" : "Request unavailable"),
            onSome: ({ message }) => message,
        },
    );

/**
 * The Cats JSON API under `/api`. It needs only an `HttpClient`, which the entry module provides:
 * `FetchHttpClient` in the browser, the `CATS` binding in the Worker, and a fake in tests.
 */
export class CatsApi extends Context.Service<
    CatsApi,
    {
        readonly deck: Effect.Effect<DeckPayload, CatsApiFailure>;
        readonly top: Effect.Effect<LeaderboardPayload, CatsApiFailure>;
        readonly photo: (id: string) => Effect.Effect<PhotoDetail, CatsApiFailure>;
        readonly heart: (input: LikeInput) => Effect.Effect<LikeResult, CatsApiFailure>;
        readonly comment: (input: CommentInput) => Effect.Effect<CommentResult, CatsApiFailure>;
    }
>()("cats/CatsApi", {
    make: Effect.gen(function* () {
        const client = (yield* HttpClient.HttpClient).pipe(
            HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
        );

        const send = <A>(
            request: HttpClientRequest.HttpClientRequest,
            schema: Schema.Codec<A, unknown>,
        ) =>
            Effect.gen(function* () {
                const response = yield* client.execute(request).pipe(Effect.mapError(unavailable));

                if (response.status >= 200 && response.status < 300) {
                    return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
                        Effect.mapError(unavailable),
                    );
                }

                const body = yield* HttpClientResponse.schemaBodyJson(FailureBody)(response).pipe(
                    Effect.option,
                );

                return yield* new CatsApiFailure({
                    status: response.status,
                    message: refusal(response.status, body),
                });
            }).pipe(
                Effect.timeoutOrElse({
                    duration: "15 seconds",
                    orElse: () => Effect.fail(unavailable()),
                }),
            );

        const post = <A>(
            path: string,
            body: LikeInput | CommentInput,
            schema: Schema.Codec<A, unknown>,
        ) =>
            HttpClientRequest.bodyJson(HttpClientRequest.post(path), body).pipe(
                Effect.mapError(unavailable),
                Effect.flatMap((request) => send(request, schema)),
            );

        return {
            deck: send(HttpClientRequest.get("/deck"), DeckPayload).pipe(
                Effect.withSpan("CatsApi.deck"),
            ),
            top: send(HttpClientRequest.get("/top"), LeaderboardPayload).pipe(
                Effect.withSpan("CatsApi.top"),
            ),
            photo: (id) =>
                send(HttpClientRequest.get(`/photo/${encodeURIComponent(id)}`), PhotoDetail).pipe(
                    Effect.withSpan("CatsApi.photo"),
                ),
            heart: (input) =>
                post("/hearts", input, LikeResult).pipe(Effect.withSpan("CatsApi.heart")),
            comment: (input) =>
                post("/comments", input, CommentResult).pipe(Effect.withSpan("CatsApi.comment")),
        };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}
