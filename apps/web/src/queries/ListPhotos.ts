import { Photo, PhotoTag } from "@artisann-port/presence/photos";
import { Query } from "@effect/ui";
import { Effect, Schema } from "effect";

import { ApiError, PortfolioHttp } from "../lib/api-client.ts";

/** One tag's photos, refetched every minute while a placement shows them. */
export class ListPhotos extends Query.Service<ListPhotos>()("portfolio/ListPhotos", {
    args: { tag: PhotoTag },
    success: Schema.Array(Photo),
    error: ApiError,
    staleTime: "60 seconds",
    refetchInterval: "60 seconds",
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* PortfolioHttp;

            return ({ tag }) => http.photos(tag);
        }),
    );
}
