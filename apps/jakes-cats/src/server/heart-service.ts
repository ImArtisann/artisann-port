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
    SITE_PHOTO_TAG,
    type CommentResult,
    type LikeResult,
} from "#domain/Contracts";
import type { VisitorRateLimitBinding } from "../env.ts";
import { spamProblem } from "./comment-filter.ts";
import { PhotosBinding } from "./deck-service.ts";
import { HeartsService } from "./hearts-service.ts";
import { ModerationService } from "./moderation-service.ts";
import { parseManagedKey } from "./photo-id.ts";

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
    /** Land one heart on one managed cat photo; a repeat is a no-op. */
    readonly heart: (
        key: string,
        visitorId: string,
        clientKey: string,
    ) => Effect.Effect<LikeResult, HeartError>;
    /** Store one comment on one managed cat photo. */
    readonly comment: (
        key: string,
        visitorId: string,
        clientKey: string,
        body: string,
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
            const enforceRateLimit = Effect.fn("Heart.rateLimit")(function* (clientKey: string) {
                const verdict = yield* Effect.tryPromise({
                    try: () => rateLimit.limit({ key: clientKey }),
                    catch: () => new HeartError({ reason: "Unavailable" }),
                });

                if (!verdict.success) return yield* new HeartError({ reason: "RateLimited" });
            });

            /** The key must be a managed cat photo, and the object must exist. */
            const requireLiveCatPhoto = Effect.fn("Heart.requirePhoto")(function* (key: string) {
                const managed = parseManagedKey(key);

                if (!Option.exists(managed, (photo) => photo.tag === SITE_PHOTO_TAG)) {
                    return yield* new HeartError({ reason: "InvalidKey" });
                }

                const object = yield* Effect.tryPromise({
                    try: () => photos.head(key),
                    catch: () => new HeartError({ reason: "Unavailable" }),
                });

                if (object === null) return yield* new HeartError({ reason: "NotFound" });
            });

            const heart = Effect.fn("Heart.heart")(function* (
                key: string,
                visitorId: string,
                clientKey: string,
            ) {
                yield* enforceRateLimit(clientKey);
                yield* requireLiveCatPhoto(key);

                const count = yield* hearts
                    .heart(key, visitorId)
                    .pipe(
                        Effect.mapError(
                            (error) => new HeartError({ reason: "Unavailable", cause: error }),
                        ),
                    );

                const outcome: LikeResult = { key, likes: count, hearted: true };

                return outcome;
            });

            const comment = Effect.fn("Heart.comment")(function* (
                key: string,
                visitorId: string,
                clientKey: string,
                body: string,
            ) {
                yield* enforceRateLimit(clientKey);

                const trimmed = body.trim();

                if (trimmed.length === 0) return yield* new HeartError({ reason: "EmptyComment" });

                if (trimmed.length > MAX_COMMENT_LENGTH) {
                    return yield* new HeartError({ reason: "CommentTooLong" });
                }

                if (Option.isSome(spamProblem(trimmed))) {
                    return yield* new HeartError({ reason: "Filtered" });
                }

                yield* requireLiveCatPhoto(key);

                const profane = yield* moderation
                    .isProfane(trimmed)
                    .pipe(
                        Effect.mapError(
                            (error) => new HeartError({ reason: "Unavailable", cause: error }),
                        ),
                    );

                if (profane) return yield* new HeartError({ reason: "Filtered" });

                const created = yield* hearts
                    .addComment(key, visitorId, trimmed)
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
