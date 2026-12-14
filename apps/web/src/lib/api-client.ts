import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { Weather } from "@artisann-port/presence/api";
import { NoteSubmissionError } from "@artisann-port/presence/api-errors";
import { GithubSnapshot } from "@artisann-port/presence/github-schema";
import { NoteSubmissionAccepted, RawNoteSubmission } from "@artisann-port/presence/notes";
import { collectPhotos, PhotoPage, type PhotoTag } from "@artisann-port/presence/photos";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

/**
 * A failed portfolio API read: the request, a non-2xx status, an undecodable body, or a timeout.
 * `operation` is the path that was read.
 */
export class ApiError extends Schema.TaggedError<ApiError, { readonly brand: unique symbol }>()(
    "PortfolioApiError",
    {
        operation: Schema.String,
        cause: Schema.Defect(),
    },
) {}

export const portfolioRequests = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    /** A GET through the provided client, decoded as `schema` once its status is 2xx. */
    const readJson = <S extends Schema.Constraint>(
        request: HttpClientRequest.HttpClientRequest,
        schema: S,
    ) =>
        client.execute(request).pipe(
            Effect.flatMap(HttpClientResponse.filterStatusOk),
            Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
            Effect.timeout("10 seconds"),
            Effect.mapError((cause) => new ApiError({ operation: request.url, cause })),
            Effect.withSpan("PortfolioApi.read", { attributes: { path: request.url } }),
        );

    const readSiteContent = readJson(HttpClientRequest.get("/api/content"), SiteContent);

    const readGithub = readJson(HttpClientRequest.get("/api/github"), GithubSnapshot);

    const readWeather = readJson(HttpClientRequest.get("/api/weather"), Weather);

    /** Every photo of `tag`, following `GET /api/photos` page by page until no next cursor. */
    const readPhotos = (tag: PhotoTag) =>
        collectPhotos(tag, (cursor) =>
            readJson(
                HttpClientRequest.get("/api/photos", {
                    urlParams: { tag, cursor: Option.getOrUndefined(cursor) },
                }),
                PhotoPage,
            ),
        );

    /**
     * `POST /api/notes`. A refusal fails with the reason the API answered; a failed request, an
     * unexpected answer or a timeout is `unavailable`. Only the failure's tag is logged, because the
     * request carries the Turnstile token.
     */
    const postNote = Effect.fn("PortfolioApi.submitNote")(
        function* (submission: RawNoteSubmission) {
            const request = yield* HttpClientRequest.schemaBodyJson(RawNoteSubmission)(
                HttpClientRequest.post("/api/notes"),
                submission,
            );

            const response = yield* client.execute(request);

            return yield* HttpClientResponse.matchStatus(response, {
                "2xx": (accepted) =>
                    HttpClientResponse.schemaBodyJson(NoteSubmissionAccepted)(accepted),
                orElse: (refused) =>
                    Effect.flatMap(
                        HttpClientResponse.schemaBodyJson(NoteSubmissionError)(refused),
                        Effect.fail,
                    ),
            });
        },
        Effect.timeout("15 seconds"),
        Effect.catchTag(
            ["HttpClientError", "HttpBodyError", "SchemaError", "TimeoutError"],
            (error) =>
                Effect.logWarning("Note delivery failed", { error: error._tag }).pipe(
                    Effect.andThen(Effect.fail(new NoteSubmissionError({ reason: "unavailable" }))),
                ),
        ),
    );

    return { readSiteContent, readGithub, readWeather, readPhotos, postNote };
});
