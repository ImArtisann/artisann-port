import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ImportPhotoFact } from "@artisann-port/cats-domain/import-photo-fact.command";
import { Photo } from "@artisann-port/cats-domain/photo.aggregate";
import { PhotoIndex } from "@artisann-port/cats-domain/photo-index.projection";
import { AuthorityMode, HeartsBinding } from "./hearts-service.ts";

export class MigrationError extends Schema.TaggedError<
    MigrationError,
    { readonly brand: unique symbol }
>()("Cats.MigrationError", {
    reason: Schema.Literals([
        "Unavailable",
        "NotPrepared",
        "WrongMode",
        "BaselineIncomplete",
        "NotConverged",
        "InvalidSource",
    ]),
    cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * The HTTP status for each refusal: storage that is unavailable may recover; every other
 * refusal conflicts with the migration state.
 */
export const MIGRATION_REFUSAL_STATUS = {
    Unavailable: 503,
    NotPrepared: 409,
    WrongMode: 409,
    BaselineIncomplete: 409,
    NotConverged: 409,
    InvalidSource: 409,
} satisfies Record<MigrationError["reason"], number>;

/** The source facts one import or export page reads: baseline hearts, baseline comments, or changes. */
export const MigrationPhase = Schema.Literals(["hearts", "comments", "changes"]);

export type MigrationPhase = typeof MigrationPhase.Type;

/** `POST /api/migration/import`: one page of `phase`, at most 100 facts. */
export const MigrationImportRequest = Schema.Struct({
    phase: MigrationPhase,
    take: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});

export type MigrationImportRequest = typeof MigrationImportRequest.Type;

/** `POST /api/migration/export`: one page of `phase` after a cursor, optionally bounded. */
export const MigrationExportRequest = Schema.Struct({
    phase: MigrationPhase,
    after: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    take: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    through: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

export type MigrationExportRequest = typeof MigrationExportRequest.Type;

const StatusRow = Schema.Struct({
    mode: AuthorityMode,
    prepared: Schema.Int,
    hearts_high: Schema.Int,
    comments_high: Schema.Int,
    hearts_cursor: Schema.Int,
    comments_cursor: Schema.Int,
    checkpoint: Schema.Int,
    fence_seq: Schema.NullOr(Schema.Int),
    handed_off_at: Schema.NullOr(Schema.String),
});

const Fact = Schema.Struct({
    cursor: Schema.Int,
    kind: Schema.Literals(["heart", "comment"]),
    photo_key: Schema.String,
    visitor_id: Schema.String,
    created_at: Schema.String,
    comment_id: Schema.NullOr(Schema.Int),
    body: Schema.NullOr(Schema.String),
});

const Difference = Schema.Struct({ differences: Schema.Int });

const HIGH_WATER_SQL =
    "UPDATE cats_migration SET prepared=1, hearts_high=(SELECT COALESCE(MAX(id),0) FROM cats_source_heart_ids), comments_high=(SELECT COALESCE(MAX(id),0) FROM photo_comments) WHERE id=1 AND mode='source' AND prepared=0";

// Compare exact rows both ways, including original identities and times.
export const DIFFERENCES_SQL = `SELECT (
    (SELECT COUNT(*) FROM (SELECT photo_key,visitor_id,created_at FROM photo_hearts EXCEPT SELECT photo_key,visitor_id,created_at FROM cats_domain_hearts)) +
    (SELECT COUNT(*) FROM (SELECT photo_key,visitor_id,created_at FROM cats_domain_hearts EXCEPT SELECT photo_key,visitor_id,created_at FROM photo_hearts)) +
    (SELECT COUNT(*) FROM (SELECT photo_key,id,visitor_id,body,created_at FROM photo_comments EXCEPT SELECT photo_key,id,visitor_id,body,created_at FROM cats_domain_comments)) +
    (SELECT COUNT(*) FROM (SELECT photo_key,id,visitor_id,body,created_at FROM cats_domain_comments EXCEPT SELECT photo_key,id,visitor_id,body,created_at FROM photo_comments))
) AS differences`;

export type MigrationStatus = typeof StatusRow.Type & {
    readonly capturedThrough: number;
    readonly differences: number;
    readonly baselineComplete: boolean;
};

export type MigrationExport = {
    readonly facts: ReadonlyArray<typeof Fact.Type>;
    readonly cursor: number;
    readonly through: number;
    readonly complete: boolean;
};

export interface MigrationOperations {
    readonly prepare: Effect.Effect<MigrationStatus, MigrationError>;
    readonly status: Effect.Effect<MigrationStatus, MigrationError>;
    readonly importPage: (
        request: MigrationImportRequest,
    ) => Effect.Effect<MigrationStatus, MigrationError>;
    readonly exportPage: (
        request: MigrationExportRequest,
    ) => Effect.Effect<MigrationExport, MigrationError>;
    readonly fence: Effect.Effect<MigrationStatus, MigrationError>;
    readonly handoff: Effect.Effect<MigrationStatus, MigrationError>;
    readonly abort: Effect.Effect<MigrationStatus, MigrationError>;
}

/** The facts one page reads: those after `after`, through `through`, at most `take` of them. */
interface FactWindow {
    readonly after: number;
    readonly through: number;
    readonly take: number;
}

/** Where a phase's facts come from, and how its import progress is kept. */
interface PhaseSource {
    /** Reads one `FactWindow` of the phase's facts in cursor order, bound as `?1`, `?2`, `?3`. */
    readonly sql: string;
    /** The status column that records how far the import has reached. */
    readonly column: "hearts_cursor" | "comments_cursor" | "checkpoint";
    /** The last fact an import may read. */
    readonly importThrough: (state: typeof StatusRow.Type) => number;
    /** The last fact an export may read by default. */
    readonly exportThrough: (state: MigrationStatus) => number;
    /** Where an import that read no facts has reached. */
    readonly emptyPageReaches: (window: FactWindow) => number;
    /** The idempotency key of one imported fact; replaying it never imports it twice. */
    readonly commandId: (cursor: number) => string;
}

/**
 * The baseline phases end at the high-water marks `prepare` fixed, so an empty page finishes them.
 * Changes have no end until the fence, so an empty page leaves the checkpoint where it was.
 */
const PHASES: Readonly<Record<MigrationPhase, PhaseSource>> = {
    hearts: {
        sql: "SELECT s.id AS cursor, 'heart' AS kind, h.photo_key,h.visitor_id,h.created_at,NULL AS comment_id,NULL AS body FROM cats_source_heart_ids s JOIN photo_hearts h ON h.photo_key=s.photo_key AND h.visitor_id=s.visitor_id WHERE s.id>?1 AND s.id<=?2 ORDER BY s.id LIMIT ?3",
        column: "hearts_cursor",
        importThrough: (state) => state.hearts_high,
        exportThrough: (state) => state.hearts_high,
        emptyPageReaches: (window) => window.through,
        commandId: (cursor) => `cats-baseline:hearts:${cursor}`,
    },
    comments: {
        sql: "SELECT id AS cursor, 'comment' AS kind, photo_key,visitor_id,created_at,id AS comment_id,body FROM photo_comments WHERE id>?1 AND id<=?2 ORDER BY id LIMIT ?3",
        column: "comments_cursor",
        importThrough: (state) => state.comments_high,
        exportThrough: (state) => state.comments_high,
        emptyPageReaches: (window) => window.through,
        commandId: (cursor) => `cats-baseline:comments:${cursor}`,
    },
    changes: {
        sql: "SELECT seq AS cursor,kind,photo_key,visitor_id,created_at,comment_id,body FROM cats_source_changes WHERE seq>?1 AND seq<=?2 ORDER BY seq LIMIT ?3",
        column: "checkpoint",
        importThrough: (state) => state.fence_seq ?? Number.MAX_SAFE_INTEGER,
        exportThrough: (state) => state.fence_seq ?? state.capturedThrough,
        emptyPageReaches: (window) => window.after,
        commandId: (cursor) => `cats-source-change:${cursor}`,
    },
};

const unavailable = () => new MigrationError({ reason: "Unavailable" });

/** Fails `WrongMode` unless the migration is in one of `allowed`. */
const requireMode = (
    state: { readonly mode: AuthorityMode },
    allowed: ReadonlyArray<AuthorityMode>,
) =>
    allowed.includes(state.mode)
        ? Effect.void
        : Effect.fail(new MigrationError({ reason: "WrongMode" }));

export class MigrationService extends Context.Service<MigrationService, MigrationOperations>()(
    "Cats.Migration",
    {
        make: Effect.gen(function* () {
            const db = yield* HeartsBinding;
            const photo = yield* Photo;
            const projection = yield* PhotoIndex.Progress;

            const run = Effect.fn("Cats.Migration.write")(function* (
                sql: string,
                ...values: ReadonlyArray<string | number>
            ) {
                const result = yield* Effect.tryPromise({
                    try: () =>
                        db
                            .prepare(sql)
                            .bind(...values)
                            .run(),
                    catch: unavailable,
                });

                if (!result.success) return yield* unavailable();
            });

            const row = Effect.tryPromise({
                try: () =>
                    db
                        .prepare(
                            "SELECT mode,prepared,hearts_high,comments_high,hearts_cursor,comments_cursor,checkpoint,fence_seq,handed_off_at FROM cats_migration WHERE id=1",
                        )
                        .first(),
                catch: unavailable,
            }).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(StatusRow)),
                Effect.mapError(unavailable),
            );

            const status = Effect.gen(function* () {
                const state = yield* row;

                const captured = yield* Effect.tryPromise({
                    try: () =>
                        db
                            .prepare(
                                "SELECT COALESCE(MAX(seq),0) AS differences FROM cats_source_changes",
                            )
                            .first(),
                    catch: unavailable,
                }).pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(Difference)),
                    Effect.mapError(unavailable),
                );

                const difference = yield* Effect.tryPromise({
                    try: () => db.prepare(DIFFERENCES_SQL).first(),
                    catch: unavailable,
                }).pipe(
                    Effect.flatMap(Schema.decodeUnknownEffect(Difference)),
                    Effect.mapError(unavailable),
                );

                return {
                    ...state,
                    capturedThrough: captured.differences,
                    differences: difference.differences,
                    baselineComplete:
                        state.prepared === 1 &&
                        state.hearts_cursor >= state.hearts_high &&
                        state.comments_cursor >= state.comments_high,
                };
            }).pipe(Effect.withSpan("Cats.Migration.status"));

            const prepare = Effect.gen(function* () {
                yield* requireMode(yield* row, ["source"]);
                yield* run(HIGH_WATER_SQL);

                return yield* status;
            });

            const readPage = Effect.fn("Cats.Migration.readPage")(function* (
                phase: MigrationPhase,
                window: FactWindow,
            ) {
                const result = yield* Effect.tryPromise({
                    try: () =>
                        db
                            .prepare(PHASES[phase].sql)
                            .bind(window.after, window.through, window.take)
                            .all(),
                    catch: unavailable,
                });

                return yield* Schema.decodeUnknownEffect(Schema.Array(Fact))(result.results).pipe(
                    Effect.mapError(
                        (error) => new MigrationError({ reason: "InvalidSource", cause: error }),
                    ),
                );
            });

            const exportPage = Effect.fn("Cats.Migration.exportPage")(function* ({
                phase,
                after,
                take,
                through,
            }: MigrationExportRequest) {
                const state = yield* status;

                if (state.prepared !== 1)
                    return yield* new MigrationError({ reason: "NotPrepared" });
                const high = PHASES[phase].exportThrough(state);
                const bound = through ?? high;

                if (
                    !Number.isSafeInteger(after) ||
                    !Number.isSafeInteger(bound) ||
                    after < 0 ||
                    bound < after ||
                    bound > high ||
                    !Number.isInteger(take) ||
                    take < 1 ||
                    take > 100
                )
                    return yield* new MigrationError({ reason: "InvalidSource" });
                const facts = yield* readPage(phase, { after, through: bound, take });
                const cursor = facts[facts.length - 1]?.cursor ?? bound;

                return {
                    facts,
                    cursor,
                    through: bound,
                    complete: facts.length < take || cursor >= bound,
                };
            });

            const importPage = Effect.fn("Cats.Migration.importPage")(function* ({
                phase,
                take,
            }: MigrationImportRequest) {
                const state = yield* row;

                if (state.prepared !== 1)
                    return yield* new MigrationError({ reason: "NotPrepared" });
                yield* requireMode(state, ["source", "fenced"]);
                const source = PHASES[phase];

                const window: FactWindow = {
                    after: state[source.column],
                    through: source.importThrough(state),
                    take: Math.min(100, Math.max(1, Math.trunc(take))),
                };

                const facts = yield* readPage(phase, window);

                yield* Effect.forEach(
                    facts,
                    (fact) =>
                        photo
                            .send(
                                new ImportPhotoFact({
                                    photoKey: fact.photo_key,
                                    kind: fact.kind,
                                    visitorId: fact.visitor_id,
                                    createdAt: fact.created_at,
                                    commentId: fact.comment_id,
                                    body: fact.body,
                                }),
                                { commandId: source.commandId(fact.cursor) },
                            )
                            .pipe(
                                Effect.mapError(
                                    (error) =>
                                        new MigrationError({
                                            reason: "InvalidSource",
                                            cause: error,
                                        }),
                                ),
                                Effect.flatMap((receipt) =>
                                    projection.caughtUp(receipt).pipe(Effect.mapError(unavailable)),
                                ),
                            ),
                    { discard: true },
                );

                yield* run(
                    `UPDATE cats_migration SET ${source.column}=MAX(${source.column},?1) WHERE id=1 AND mode!='domain'`,
                    facts[facts.length - 1]?.cursor ?? source.emptyPageReaches(window),
                );

                return yield* status;
            });

            const fence = Effect.gen(function* () {
                const state = yield* status;

                if (!state.baselineComplete)
                    return yield* new MigrationError({ reason: "BaselineIncomplete" });
                yield* requireMode(state, ["source", "fenced"]);
                // This statement serializes with trigger-protected source mutations.
                yield* run(
                    "UPDATE cats_migration SET mode='fenced', fence_seq=(SELECT COALESCE(MAX(seq),0) FROM cats_source_changes) WHERE id=1 AND mode='source'",
                );

                return yield* status;
            });

            const handoff = Effect.gen(function* () {
                const state = yield* status;

                // A repeated handoff confirms the one that already happened.
                if (state.mode === "domain") return state;
                yield* requireMode(state, ["fenced"]);

                if (
                    !state.baselineComplete ||
                    state.checkpoint < (state.fence_seq ?? 0) ||
                    state.differences !== 0
                )
                    return yield* new MigrationError({ reason: "NotConverged" });
                yield* run(
                    `UPDATE cats_migration SET mode='domain', handed_off_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=1 AND mode='fenced' AND prepared=1 AND hearts_cursor>=hearts_high AND comments_cursor>=comments_high AND checkpoint>=fence_seq AND (SELECT differences FROM (${DIFFERENCES_SQL}))=0`,
                );
                const after = yield* status;

                if (after.mode !== "domain")
                    return yield* new MigrationError({ reason: "NotConverged" });

                return after;
            });

            const abort = Effect.gen(function* () {
                yield* requireMode(yield* row, ["source", "fenced"]);
                yield* run(
                    "UPDATE cats_migration SET mode='source', fence_seq=NULL WHERE id=1 AND mode='fenced'",
                );

                return yield* status;
            });

            return {
                prepare,
                status,
                importPage,
                exportPage,
                fence,
                handoff,
                abort,
            };
        }),
    },
) {
    static readonly layer = Layer.effect(this, this.make);
}
