import { GithubSnapshot } from "@artisann-port/presence/github-schema";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ApiError } from "../lib/api-client.ts";

/** `GET /api/github` at the page's origin, decoded once its status is 2xx. */
export class GetGithubActivity extends Query.Service<GetGithubActivity>()(
    "portfolio/GetGithubActivity",
    {
        success: GithubSnapshot,
        error: ApiError,
        staleTime: "15 minutes",
        refetchInterval: "15 minutes",
    },
) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient;

            return () =>
                client.get("/api/github").pipe(
                    Effect.flatMap(HttpClientResponse.filterStatusOk),
                    Effect.flatMap(HttpClientResponse.schemaBodyJson(GithubSnapshot)),
                    Effect.timeout("10 seconds"),
                    Effect.mapError((cause) => new ApiError({ operation: "/api/github", cause })),
                );
        }),
    );
}
