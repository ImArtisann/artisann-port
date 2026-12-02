import { Effect, Layer, Predicate, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

/**
 * An `HttpClient` that answers each request from `answer` instead of the network, so the real
 * queries and commands check the status, decode the body and map failures as in the browser.
 */
export const scriptedHttp = (
    answer: (request: HttpClientRequest.HttpClientRequest) => Effect.Effect<Response>,
) =>
    Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.makeWith<
            HttpClientError.HttpClientError,
            never,
            HttpClientError.HttpClientError,
            never
        >(
            Effect.flatMap((request) =>
                Effect.map(answer(request), (response) =>
                    HttpClientResponse.fromWeb(request, response),
                ),
            ),
            Effect.succeed,
        ),
    );

/** The request's JSON body, decoded as `schema`; anything else is a defect of the test. */
export const requestJson = <A, I>(
    schema: Schema.Codec<A, I>,
    { body }: HttpClientRequest.HttpClientRequest,
): Effect.Effect<A> =>
    Predicate.isTagged(body, "Uint8Array")
        ? Schema.decodeEffect(Schema.fromJsonString(schema))(
              new TextDecoder().decode(body.body),
          ).pipe(Effect.orDie)
        : Effect.die("expected a JSON request body");

/** A failing answer, as the API sends when its backend is unavailable. */
export const unavailable = () => new Response(null, { status: 503 });
