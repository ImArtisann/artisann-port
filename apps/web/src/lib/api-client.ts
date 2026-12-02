import { NoteSubmissionAccepted, type NoteSubmission } from "@artisann-port/presence/notes";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

/**
 * A failed portfolio API call: the request, a non-2xx status, an undecodable body, or a timeout.
 * Each query and command owns its typed call and maps its failure here, naming the `operation`.
 */
export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()(
    "PortfolioApiError",
    {
        operation: Schema.String,
        cause: Schema.Defect(),
    },
) {}

/** `POST /api/notes` through the provided client, decoding the answer once its status is 2xx. */
export const notePoster = Effect.map(
    HttpClient.HttpClient,
    (client) => (submission: NoteSubmission) =>
        HttpClientRequest.post("/api/notes").pipe(
            HttpClientRequest.bodyJson(submission),
            Effect.flatMap(client.execute),
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap(HttpClientResponse.schemaBodyJson(NoteSubmissionAccepted)),
            Effect.timeout("15 seconds"),
            Effect.mapError((cause) => new ApiError({ operation: "notes", cause })),
            Effect.withSpan("postNote"),
        ),
);
