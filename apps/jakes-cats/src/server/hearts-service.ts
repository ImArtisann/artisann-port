import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AcceptComment, type CommentBody } from "@artisann-port/cats-domain/accept-comment.command";
import { HeartPhoto } from "@artisann-port/cats-domain/heart-photo.command";
import { Photo } from "@artisann-port/cats-domain/photo.aggregate";
import { PhotoIndex } from "@artisann-port/cats-domain/photo-index.projection";
import { Timestamp } from "@artisann-port/cats-domain/photo.id";
import type { PhotoTag } from "@artisann-port/presence/photos";
import { MAX_COMMENTS_PER_PHOTO, type CatPhotoKey, type PhotoComment } from "#domain/Contracts";
import type { VisitorId } from "./visitor.ts";

export interface HeartsStatement {
    bind(...values: unknown[]): HeartsStatement;
    all(): Promise<{ readonly results: ReadonlyArray<unknown> }>;
    first(): Promise<Schema.Json>;
    run(): Promise<HeartsRunResult>;
}

export interface HeartsRunResult {
    readonly success: boolean;
}

export interface HeartsD1Binding {
    prepare(query: string): HeartsStatement;
}

export class HeartsBinding extends Context.Service<HeartsBinding, HeartsD1Binding>()(
    "Hearts.Binding",
) {}

export class HeartsError extends Schema.TaggedError<
    HeartsError,
    { readonly brand: unique symbol }
>()("Hearts.Error", {
    operation: Schema.Literals(["counts", "hearted", "heart", "register", "comments", "comment"]),
    cause: Schema.optional(Schema.Defect()),
}) {}

export interface HeartsOperations {
    readonly countsFor: (tag: PhotoTag) => Effect.Effect<ReadonlyMap<string, number>, HeartsError>;
    readonly heartedBy: (visitorId: VisitorId) => Effect.Effect<ReadonlySet<string>, HeartsError>;
    readonly heart: (key: CatPhotoKey, visitorId: VisitorId) => Effect.Effect<number, HeartsError>;
    readonly register: (
        key: string,
        tag: PhotoTag,
        uploadedAt: DateTime.Utc,
    ) => Effect.Effect<void, HeartsError>;
    /** The photo's newest comments, at most `MAX_COMMENTS_PER_PHOTO` of them. */
    readonly commentsFor: (
        key: CatPhotoKey,
        visitorId: VisitorId,
    ) => Effect.Effect<PhotoComment[], HeartsError>;
    readonly addComment: (
        key: CatPhotoKey,
        visitorId: VisitorId,
        body: CommentBody,
    ) => Effect.Effect<PhotoComment, HeartsError>;
}

/** The visitor reads and writes, which the migration's active authority answers. */
type HeartsAuthority = Omit<HeartsOperations, "register">;

export const HEARTS_COUNTS_SQL =
    "SELECT h.photo_key AS key, COUNT(*) AS likes FROM photo_hearts h WHERE h.photo_key LIKE ?1 || '/%' GROUP BY h.photo_key";

export const HEARTS_HEARTED_SQL = "SELECT photo_key AS key FROM photo_hearts WHERE visitor_id = ?1";

export const HEARTS_HEART_SQL =
    "INSERT INTO photo_hearts (photo_key, visitor_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING";

export const HEARTS_COUNT_SQL = "SELECT COUNT(*) AS likes FROM photo_hearts WHERE photo_key = ?1";

export const PHOTOS_REGISTER_SQL =
    "INSERT INTO photos (key, tag, uploaded_at, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO NOTHING";

export const COMMENTS_FOR_SQL =
    "SELECT id, visitor_id, body, created_at FROM photo_comments WHERE photo_key = ?1 ORDER BY id DESC LIMIT ?2";

export const COMMENT_INSERT_SQL =
    "INSERT INTO photo_comments (photo_key, visitor_id, body, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING id, visitor_id, body, created_at";

const CountRow = Schema.Struct({
    key: Schema.String,
    likes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const Count = Schema.Struct({ likes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) });

const KeyRow = Schema.Struct({ key: Schema.String });

const CommentRow = Schema.Struct({
    id: Schema.Int,
    visitor_id: Schema.String,
    body: Schema.String,
    created_at: Timestamp,
});

/**
 * Which store answers hearts and comments: the source D1 tables, the source frozen for the
 * handoff, or the Domain model after it.
 */
export const AuthorityMode = Schema.Literals(["source", "fenced", "domain"]);

export type AuthorityMode = typeof AuthorityMode.Type;

export const AuthorityRow = Schema.Struct({ mode: AuthorityMode });

export const authorityMode = Effect.fn("Cats.authorityMode")(function* (db: HeartsD1Binding) {
    const row = yield* Effect.tryPromise({
        try: () => db.prepare("SELECT mode FROM cats_migration WHERE id = 1").first(),
        catch: () => new HeartsError({ operation: "counts" }),
    });

    return (yield* Schema.decodeUnknownEffect(AuthorityRow)(row).pipe(
        Effect.mapError((error) => new HeartsError({ operation: "counts", cause: error })),
    )).mode;
});

const failure = (operation: HeartsError["operation"]) => () => new HeartsError({ operation });

export class HeartsService extends Context.Service<HeartsService, HeartsOperations>()(
    "Hearts.Service",
    {
        make: Effect.gen(function* () {
            const db = yield* HeartsBinding;
            const photo = yield* Photo;
            const projection = yield* PhotoIndex.Progress;

            /**
             * One statement's decoded rows; a failed `prepare`, `bind` or read, or a bad row,
             * fails `operation`.
             */
            const rows = <A>(
                operation: HeartsError["operation"],
                statement: () => HeartsStatement,
                row: Schema.Codec<A, unknown>,
            ) =>
                Effect.tryPromise({ try: () => statement().all(), catch: failure(operation) }).pipe(
                    Effect.flatMap((result) =>
                        Schema.decodeEffect(Schema.Array(row))(result.results).pipe(
                            Effect.mapError(failure(operation)),
                        ),
                    ),
                );

            /** One statement's first row, decoded, as `rows` does. */
            const firstRow = <A>(
                operation: HeartsError["operation"],
                statement: () => HeartsStatement,
                row: Schema.Codec<A, unknown>,
            ) =>
                Effect.tryPromise({
                    try: () => statement().first(),
                    catch: failure(operation),
                }).pipe(
                    Effect.flatMap((first) =>
                        Schema.decodeEffect(row)(first).pipe(Effect.mapError(failure(operation))),
                    ),
                );

            /** Heart counts per photo of a collection, from the source table or its projection. */
            const countsIn = (table: string) => (tag: PhotoTag) =>
                rows(
                    "counts",
                    () => db.prepare(HEARTS_COUNTS_SQL.replace("photo_hearts", table)).bind(tag),
                    CountRow,
                ).pipe(Effect.map((counts) => new Map(counts.map((row) => [row.key, row.likes]))));

            /** The photos a visitor hearted, from the source table or its projection. */
            const heartedIn = (table: string) => (visitorId: VisitorId) =>
                rows(
                    "hearted",
                    () =>
                        db
                            .prepare(HEARTS_HEARTED_SQL.replace("photo_hearts", table))
                            .bind(visitorId),
                    KeyRow,
                ).pipe(Effect.map((keys) => new Set(keys.map((row) => row.key))));

            const source: HeartsAuthority = {
                countsFor: countsIn("photo_hearts"),
                heartedBy: heartedIn("photo_hearts"),
                heart: Effect.fnUntraced(function* (key, visitorId) {
                    const createdAt = DateTime.formatIso(yield* DateTime.now);

                    const written = yield* Effect.tryPromise({
                        try: () =>
                            db.prepare(HEARTS_HEART_SQL).bind(key, visitorId, createdAt).run(),
                        catch: failure("heart"),
                    });

                    if (!written.success) return yield* new HeartsError({ operation: "heart" });

                    const count = yield* firstRow(
                        "heart",
                        () => db.prepare(HEARTS_COUNT_SQL).bind(key),
                        Count,
                    );

                    return count.likes;
                }),
                commentsFor: (key, visitorId) =>
                    rows(
                        "comments",
                        () => db.prepare(COMMENTS_FOR_SQL).bind(key, MAX_COMMENTS_PER_PHOTO),
                        CommentRow,
                    ).pipe(
                        Effect.map((comments) =>
                            comments.map((row) => ({
                                id: row.id,
                                body: row.body,
                                createdAt: row.created_at,
                                mine: row.visitor_id === visitorId,
                            })),
                        ),
                    ),
                addComment: Effect.fnUntraced(function* (key, visitorId, body) {
                    const createdAt = DateTime.formatIso(yield* DateTime.now);

                    const comment = yield* firstRow(
                        "comment",
                        () => db.prepare(COMMENT_INSERT_SQL).bind(key, visitorId, body, createdAt),
                        CommentRow,
                    );

                    return {
                        id: comment.id,
                        body: comment.body,
                        createdAt: comment.created_at,
                        mine: true,
                    };
                }),
            };

            const domain: HeartsAuthority = {
                countsFor: countsIn("cats_domain_hearts"),
                heartedBy: heartedIn("cats_domain_hearts"),
                heart: Effect.fnUntraced(function* (key, visitorId) {
                    const receipt = yield* photo.send(new HeartPhoto({ photoKey: key, visitorId }));
                    yield* projection.caughtUp(receipt).pipe(Effect.mapError(failure("heart")));

                    // No-op receipts have no events for caughtUp to wait on.
                    if (receipt.events.length === 0) {
                        const projected = yield* firstRow(
                            "heart",
                            () =>
                                db
                                    .prepare(
                                        HEARTS_COUNT_SQL.replace(
                                            "photo_hearts",
                                            "cats_domain_hearts",
                                        ),
                                    )
                                    .bind(key),
                            Count,
                        );

                        if (projected.likes < receipt.reply.likes)
                            return yield* new HeartsError({ operation: "heart" });
                    }

                    return receipt.reply.likes;
                }),
                commentsFor: (key, visitorId) =>
                    Effect.map(photo.get(key), (state) =>
                        [...state.comments]
                            .sort((a, b) => b.id - a.id)
                            .slice(0, MAX_COMMENTS_PER_PHOTO)
                            .map((comment) => ({
                                id: comment.id,
                                body: comment.body,
                                createdAt: comment.createdAt,
                                mine: comment.visitorId === visitorId,
                            })),
                    ),
                addComment: Effect.fnUntraced(function* (key, visitorId, body) {
                    const receipt = yield* photo
                        .send(new AcceptComment({ photoKey: key, visitorId, body }))
                        .pipe(Effect.mapError(failure("comment")));

                    yield* projection.caughtUp(receipt).pipe(Effect.mapError(failure("comment")));
                    const comment = receipt.reply.comment;

                    if (comment === null) return yield* new HeartsError({ operation: "comment" });

                    return {
                        id: comment.id,
                        body: comment.body,
                        createdAt: comment.createdAt,
                        mine: true,
                    };
                }),
            };

            const authorities: Readonly<Record<AuthorityMode, HeartsAuthority>> = {
                source,
                // The fence freezes the source for convergence: reads go on, writes wait for the
                // handoff.
                fenced: {
                    ...source,
                    heart: () => Effect.fail(new HeartsError({ operation: "heart" })),
                    addComment: () => Effect.fail(new HeartsError({ operation: "comment" })),
                },
                domain,
            };

            /** The authority the migration has made active, read again for every call. */
            const active = Effect.map(authorityMode(db), (mode) => authorities[mode]);

            const register = Effect.fn("Hearts.register")(function* (
                key: string,
                tag: PhotoTag,
                uploadedAt: DateTime.Utc,
            ) {
                const createdAt = DateTime.formatIso(yield* DateTime.now);

                const written = yield* Effect.tryPromise({
                    try: () =>
                        db
                            .prepare(PHOTOS_REGISTER_SQL)
                            .bind(key, tag, DateTime.formatIso(uploadedAt), createdAt)
                            .run(),
                    catch: failure("register"),
                });

                if (!written.success) return yield* new HeartsError({ operation: "register" });
            });

            return {
                countsFor: Effect.fn("Hearts.countsFor")(function* (tag: PhotoTag) {
                    return yield* (yield* active).countsFor(tag);
                }),
                heartedBy: Effect.fn("Hearts.heartedBy")(function* (visitorId: VisitorId) {
                    return yield* (yield* active).heartedBy(visitorId);
                }),
                heart: Effect.fn("Hearts.heart")(function* (
                    key: CatPhotoKey,
                    visitorId: VisitorId,
                ) {
                    return yield* (yield* active).heart(key, visitorId);
                }),
                register,
                commentsFor: Effect.fn("Hearts.commentsFor")(function* (
                    key: CatPhotoKey,
                    visitorId: VisitorId,
                ) {
                    return yield* (yield* active).commentsFor(key, visitorId);
                }),
                addComment: Effect.fn("Hearts.addComment")(function* (
                    key: CatPhotoKey,
                    visitorId: VisitorId,
                    body: CommentBody,
                ) {
                    return yield* (yield* active).addComment(key, visitorId, body);
                }),
            };
        }),
    },
) {
    static readonly layer = Layer.effect(this, this.make);
}
