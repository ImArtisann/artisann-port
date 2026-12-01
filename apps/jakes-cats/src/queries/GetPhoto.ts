import { CatsApiFailure } from "#domain/ApiFailure";
import { PhotoDetail, PhotoId } from "#domain/Contracts";
import { Query } from "@effect/ui";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CatsApi } from "../photos/services/CatsApi.ts";

/** One photo with its comments, `null` for a photo the server doesn't know. */
export const LoadedPhoto = Schema.Struct({
    detail: Schema.NullOr(PhotoDetail),
    /** When the photo loaded, which the comments' times count from until the clock ticks. */
    loadedAt: Schema.Finite,
});

export type LoadedPhoto = typeof LoadedPhoto.Type;

/** A photo for one visit of its page; each navigation is a new `visit`. */
export class GetPhoto extends Query.Service<GetPhoto>()("cats/GetPhoto", {
    args: { id: PhotoId, visit: Schema.Finite },
    success: LoadedPhoto,
    error: CatsApiFailure,
    staleTime: "Infinity",
    idleTimeToLive: 0,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* CatsApi;

            return ({ id }) =>
                Effect.gen(function* () {
                    const detail = yield* api
                        .photo(id)
                        .pipe(
                            Effect.catchTag("CatsApiFailure", (failure) =>
                                failure.status === 404
                                    ? Effect.succeed(null)
                                    : Effect.fail(failure),
                            ),
                        );

                    return { detail, loadedAt: yield* Clock.currentTimeMillis };
                });
        }),
    );
}
