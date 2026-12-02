import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { keepNewestContent } from "#domain/Content";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ApiError } from "../lib/api-client.ts";

/** `GET /api/content` from the provided client, decoded once its status is 2xx. */
export const readSiteContent = Effect.flatMap(HttpClient.HttpClient, (client) =>
    client.get("/api/content").pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(SiteContent)),
        Effect.timeout("10 seconds"),
        Effect.mapError((cause) => new ApiError({ operation: "/api/content", cause })),
    ),
);

/**
 * The content API, read on mount and every minute; a failed read keeps the last content, and a
 * read older than one before it yields that newer one again.
 */
export class GetSiteContent extends Query.Service<GetSiteContent>()("portfolio/GetSiteContent", {
    success: SiteContent,
    error: ApiError,
    staleTime: "60 seconds",
    refetchInterval: "60 seconds",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const newest = yield* Ref.make(Option.none<SiteContent>());

            return () =>
                Effect.flatMap(readSiteContent, (content) =>
                    Ref.modify(newest, (kept) => keepNewestContent(kept, content)),
                );
        }),
    );
}
