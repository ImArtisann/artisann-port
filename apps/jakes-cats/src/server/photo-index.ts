import { WorkerEnvironment } from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";
import { PhotoIndex } from "@artisann-port/cats-domain/photo-index.projection";
import type { CatsWorkerEnv } from "../env.ts";

/** The D1 batch behind one projection step was rejected. */
class PhotoIndexWriteError extends Schema.TaggedError<
    PhotoIndexWriteError,
    { readonly brand: unique symbol }
>()("Cats.PhotoIndexWriteError", { cause: Schema.Defect() }) {}

export const PhotoIndexLive = PhotoIndex.toLayer(
    Effect.gen(function* () {
        const native = yield* WorkerEnvironment;
        // SAFETY: CatsBackend declares the LIKES D1 binding in its Worker environment.
        const env = native as CatsWorkerEnv;
        const database = env.LIKES;

        return Effect.fn("Cats.PhotoIndex")(function* (batch) {
            const statements = batch.map(({ key, event }) =>
                Match.value(event).pipe(
                    Match.tagsExhaustive({
                        HeartRecorded: (heart) =>
                            database
                                .prepare(
                                    "INSERT INTO cats_domain_hearts (photo_key, visitor_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING",
                                )
                                .bind(key.id, heart.visitorId, heart.createdAt),
                        CommentAccepted: (accepted) =>
                            database
                                .prepare(
                                    "INSERT INTO cats_domain_comments (photo_key, id, visitor_id, body, created_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT DO NOTHING",
                                )
                                .bind(
                                    key.id,
                                    accepted.comment.id,
                                    accepted.comment.visitorId,
                                    accepted.comment.body,
                                    accepted.comment.createdAt,
                                ),
                    }),
                ),
            );

            if (statements.length !== 0) {
                // A rejected batch stays a defect: the projection handler has no error channel.
                const results = yield* Effect.tryPromise({
                    try: () => database.batch(statements),
                    catch: (cause) => new PhotoIndexWriteError({ cause }),
                }).pipe(Effect.orDie);

                if (results.some((result) => !result.success))
                    return yield* Effect.die(new Error("Cats projection write failed"));
            }
        });
    }),
);
