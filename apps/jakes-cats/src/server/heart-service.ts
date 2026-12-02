/**
 * The visitor's two write actions. The edge rate limiter runs first per client,
 * the photo key must be a managed photo that actually exists in the bucket,
 * and the reply is authoritative from the active source or Domain aggregate.
 * Domain writes wait for the D1 projection before acknowledging success.
 * A repeat heart from the same visitor never raises the count. Comments are
 * trimmed, length-checked and moderated before the trusted command is sent.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
    MAX_COMMENT_LENGTH,
    decodeCatPhotoKey,
    type CommentInput,
    type CommentResult,
    type LikeInput,
    type LikeResult,
} from "#domain/Contracts";
import type { VisitorRateLimitBinding } from "../env.ts";
import { spamProblem } from "./comment-filter.ts";
import { PhotosBinding } from "./deck-service.ts";
import { HeartsService } from "./hearts-service.ts";
import { ModerationService } from "./moderation-service.ts";
import type { ClientKey, Requester } from "./visitor.ts";

export class HeartError extends Schema.TaggedError<HeartError, { readonly brand: unique symbol }>()(
    "Heart.Error",
    {
        reason: Schema.Literals([
            "InvalidKey",
            "NotFound",
            "RateLimited",
            "Unavailable",
            "EmptyComment",
            "CommentTooLong",
            "Filtered",
        ]),
        cause: Schema.optional(Schema.Defect()),
    },
) {}

/** Cloudflare's simple edge rate limiter (60 requests / 60 seconds per key). */
export class RateLimitBinding extends Context.Service<RateLimitBinding, VisitorRateLimitBinding>()(
    "Heart.RateLimit",
) {}

export interface HeartOperations {
    /** Land the requester's heart on one managed cat photo; a repeat is a no-op. */
    readonly heart: (
        input: LikeInput,
        requester: Requester,
    ) => Effect.Effect<LikeResult, HeartError>;
    /** Store the requester's comment on one managed cat photo. */
    readonly comment: (
        input: CommentInput,
        requester: Requester,
    ) => Effect.Effect<CommentResult, HeartError>;
}

/** Adapter checks finish before the active authority receives a mutation. */
export class HeartService extends Context.Service<HeartService, HeartOperations>()(
    "Heart.Service",
    {
        make: Effect.gen(function* () {
            const photos = yield* PhotosBinding;
            const hearts = yield* HeartsService;
            const rateLimit = yield* RateLimitBinding;
            const moderation = yield* ModerationService;

            /** Both actions start here: a refused client never reaches storage. */
            const enforceRateLimit = Effect.fn("Heart.rateLimit")(function* (client: ClientKey) {
                const verdict = yield* Effect.tryPromise({
                    try: () => rateLimit.limit({ key: client }),
                    catch: () => new HeartError({ reason: "Unavailable" }),
                });

                if (!verdict.success) return yield* new HeartError({ reason: "RateLimited" });
            });

            /** The key must name a managed cat photo whose object exists; it comes back decoded. */
            const requireLiveCatPhoto = Effect.fn("Heart.requirePhoto")(function* (key: string) {
                const managed = decodeCatPhotoKey(key);

                if (Option.isNone(managed)) return yield* new HeartError({ reason: "InvalidKey" });

                const object = yield* Effect.tryPromise({
                    try: () => photos.head(managed.value),
                    catch: () => new HeartError({ reason: "Unavailable" }),
                });

                if (object === null) return yield* new HeartError({ reason: "NotFound" });

                return managed.value;
            });

            const heart = Effect.fn("Heart.heart")(function* (
                input: LikeInput,
                requester: Requester,
            ) {
                yield* enforceRateLimit(requester.client);
                const photo = yield* requireLiveCatPhoto(input.key);

                const count = yield* hearts
                    .heart(photo, requester.visitorId)
                    .pipe(
                        Effect.mapError(
                            (error) => new HeartError({ reason: "Unavailable", cause: error }),
                        ),
                    );

                const outcome: LikeResult = { key: photo, likes: count, hearted: true };

                return outcome;
            });

            const comment = Effect.fn("Heart.comment")(function* (
                input: CommentInput,
                requester: Requester,
            ) {
                yield* enforceRateLimit(requester.client);

                const trimmed = input.body.trim();

                if (trimmed.length === 0) return yield* new HeartError({ reason: "EmptyComment" });

                if (trimmed.length > MAX_COMMENT_LENGTH) {
                    return yield* new HeartError({ reason: "CommentTooLong" });
                }

                if (Option.isSome(spamProblem(trimmed))) {
                    return yield* new HeartError({ reason: "Filtered" });
                }

                const photo = yield* requireLiveCatPhoto(input.key);

                const profane = yield* moderation
                    .isProfane(trimmed)
                    .pipe(
                        Effect.mapError(
                            (error) => new HeartError({ reason: "Unavailable", cause: error }),
                        ),
                    );

                if (profane) return yield* new HeartError({ reason: "Filtered" });

                const created = yield* hearts
                    .addComment(photo, requester.visitorId, trimmed)
                    .pipe(
                        Effect.mapError(
                            (error) => new HeartError({ reason: "Unavailable", cause: error }),
                        ),
                    );

                return { comment: created } satisfies CommentResult;
            });

            return { heart, comment };
        }),
    },
) {
    static readonly layer = Layer.effect(this, this.make);
}
