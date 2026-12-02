import { collectPhotos, Photo, PhotoPage, PhotoTag } from "@artisann-port/presence/photos";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { ApiError } from "../lib/api-client.ts";

/**
 * One tag's photos, refetched every minute while a placement shows them. Follows
 * `GET /api/photos` page by page, decoding each 2xx page, until the listing has no next cursor.
 */
export class ListPhotos extends Query.Service<ListPhotos>()("portfolio/ListPhotos", {
    args: { tag: PhotoTag },
    success: Schema.Array(Photo),
    error: ApiError,
    staleTime: "60 seconds",
    refetchInterval: "60 seconds",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const client = yield* HttpClient.HttpClient;

            return ({ tag }) =>
                collectPhotos(tag, (cursor) =>
                    client
                        .get("/api/photos", {
                            urlParams: { tag, cursor: Option.getOrUndefined(cursor) },
                        })
                        .pipe(
                            Effect.flatMap(HttpClientResponse.filterStatusOk),
                            Effect.flatMap(HttpClientResponse.schemaBodyJson(PhotoPage)),
                            Effect.timeout("10 seconds"),
                        ),
                ).pipe(Effect.mapError((cause) => new ApiError({ operation: "photos", cause })));
        }),
    );
}
