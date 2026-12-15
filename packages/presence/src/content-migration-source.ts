import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
    ContentDecision,
    ContentSnapshot,
    Revision,
    SourceEpoch,
    SourcePosition,
} from "@artisann-port/portfolio-domain/content/content-state";
import { decodeContentDocument } from "@artisann-port/portfolio-domain/content";
import {
    CONTENT_WRITER_OBJECT_NAME,
    type ContentWriterRpc,
    type ContentWriterBinding,
    type DurableObjectIdLike,
    type DurableObjectStorageLike,
    type DurableObjectTransactionLike,
} from "./content-writer.ts";

const CONTROL_KEY = "migration:control";

const BASELINE_KEY = "migration:baseline";

const ENTRY_PREFIX = "migration:entry:";

const MAX_PAGE_SIZE = 100;

/** Final decision markers, in storage key order: every `deleted:` key sorts first. */
const DECISION_PREFIXES = ["deleted:", "rejected:"] as const;

/** How many records or decisions one migration page may carry. */
export const MigrationPageSize = Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: MAX_PAGE_SIZE }),
);

export type MigrationPageSize = typeof MigrationPageSize.Type;

export const ContentMigrationControl = Schema.Struct({
    epoch: SourceEpoch,
    mode: Schema.Literals(["legacy", "fenced", "domain"]),
    sequence: Revision,
});

export type ContentMigrationControl = typeof ContentMigrationControl.Type;

/** A content snapshot plus the one decision its source mutation recorded, if any. */
export const ContentMigrationRecord = Schema.Struct({
    ...SourcePosition.fields,
    snapshot: ContentSnapshot,
    decision: Schema.NullOr(ContentDecision),
});

export type ContentMigrationRecord = typeof ContentMigrationRecord.Type;

export const ContentMigrationStatus = Schema.Struct({
    control: Schema.NullOr(ContentMigrationControl),
    snapshot: ContentSnapshot,
});

export type ContentMigrationStatus = typeof ContentMigrationStatus.Type;

export const ContentMigrationPage = Schema.Struct({
    entries: Schema.Array(ContentMigrationRecord),
    sequence: Revision,
});

export type ContentMigrationPage = typeof ContentMigrationPage.Type;

/** One bounded page of final decisions. `cursor` is the last marker key read. */
export const ContentDecisionPage = Schema.Struct({
    decisions: Schema.Array(ContentDecision),
    cursor: Schema.NullOr(Schema.NonEmptyString),
    complete: Schema.Boolean,
});

export type ContentDecisionPage = typeof ContentDecisionPage.Type;

export const ContentMigrationReason = Schema.Literals([
    "unavailable",
    "conflict",
    "not-prepared",
    "fenced",
    "invalid",
]);

export class ContentMigrationFailure extends Schema.TaggedError<
    ContentMigrationFailure,
    { readonly brand: unique symbol }
>()("ContentMigrationFailure", { reason: ContentMigrationReason }) {}

/**
 * Durable Object RPC keeps only an error's message, so typed migration
 * failures cross the boundary as values; a rejection means the call itself failed.
 */
export type ContentMigrationResult<A> =
    | { readonly ok: true; readonly value: A }
    | { readonly ok: false; readonly reason: typeof ContentMigrationReason.Type };

export const contentMigrationResult = <A, I>(value: Schema.Codec<A, I>) =>
    Schema.Union([
        Schema.Struct({ ok: Schema.Literal(true), value }),
        Schema.Struct({ ok: Schema.Literal(false), reason: ContentMigrationReason }),
    ]);

export interface ContentMigrationSource extends ContentWriterRpc {
    migrationPrepare(
        epoch: SourcePosition["epoch"],
    ): Promise<ContentMigrationResult<ContentMigrationRecord>>;
    migrationStatus(): Promise<ContentMigrationResult<ContentMigrationStatus>>;
    migrationBaseline(): Promise<ContentMigrationResult<ContentMigrationRecord>>;
    migrationEntries(
        after: SourcePosition["sequence"],
        take: number,
    ): Promise<ContentMigrationResult<ContentMigrationPage>>;
    migrationDecisions(
        after: ContentDecisionPage["cursor"],
        take: number,
    ): Promise<ContentMigrationResult<ContentDecisionPage>>;
    migrationFence(
        epoch: SourcePosition["epoch"],
        sequence: SourcePosition["sequence"],
    ): Promise<ContentMigrationResult<ContentMigrationRecord>>;
    migrationComplete(
        epoch: SourcePosition["epoch"],
        sequence: SourcePosition["sequence"],
    ): Promise<ContentMigrationResult<ContentMigrationControl>>;
}

export interface ContentMigrationBinding extends ContentWriterBinding {
    get(id: DurableObjectIdLike): ContentMigrationSource;
}

/**
 * One wrap of the native namespace at the composition root. Each call resolves a fresh
 * stub, because a stub that saw an exception may stay broken.
 */
export function contentMigrationSource(namespace: ContentMigrationBinding): ContentMigrationSource {
    const source = () => namespace.get(namespace.idFromName(CONTENT_WRITER_OBJECT_NAME));

    return {
        getState: () => source().getState(),
        apply: (action) => source().apply(action),
        migrationPrepare: (epoch) => source().migrationPrepare(epoch),
        migrationStatus: () => source().migrationStatus(),
        migrationBaseline: () => source().migrationBaseline(),
        migrationEntries: (after, take) => source().migrationEntries(after, take),
        migrationDecisions: (after, take) => source().migrationDecisions(after, take),
        migrationFence: (epoch, sequence) => source().migrationFence(epoch, sequence),
        migrationComplete: (epoch, sequence) => source().migrationComplete(epoch, sequence),
    };
}

function call<A>(evaluate: () => Promise<A>) {
    return Effect.tryPromise({
        try: evaluate,
        // A transaction rejects with its body's typed failure; keep that reason.
        catch: (cause) =>
            Schema.is(ContentMigrationFailure)(cause)
                ? cause
                : new ContentMigrationFailure({ reason: "unavailable" }),
    }).pipe(
        Effect.timeoutOrElse({
            duration: "5 seconds",
            orElse: () => Effect.fail(new ContentMigrationFailure({ reason: "unavailable" })),
        }),
    );
}

function decode<A, I>(schema: Schema.Codec<A, I>, value: I) {
    return Schema.decodeEffect(schema)(value).pipe(
        Effect.tapError((error) => Effect.logWarning("ContentMigration.decode failed", error._tag)),
        Effect.mapError(() => new ContentMigrationFailure({ reason: "unavailable" })),
    );
}

const readControl = (storage: DurableObjectTransactionLike) =>
    call(() => storage.get<ContentMigrationControl>(CONTROL_KEY)).pipe(
        Effect.flatMap((value) =>
            Effect.transposeOption(
                Option.map(value, (control) => decode(ContentMigrationControl, control)),
            ),
        ),
    );

const isLegacyMode = Schema.is(ContentMigrationControl.fields.mode.pick(["legacy"]));

const allowsLegacyWrites = Option.match({
    onNone: () => true,
    onSome: (control: ContentMigrationControl) => isLegacyMode(control.mode),
});

const isPreparationEpoch = Schema.is(SourceEpoch.check(Schema.isMaxLength(128)));

const isPageSize = Schema.is(MigrationPageSize);

/** Check both coordinates inside the transaction that advances the migration fence. */
const controlAt = Effect.fn("ContentMigration.controlAt")(function* (
    storage: DurableObjectTransactionLike,
    position: SourcePosition,
) {
    const stored = yield* readControl(storage);

    if (Option.isNone(stored))
        return yield* new ContentMigrationFailure({ reason: "not-prepared" });

    const control = stored.value;

    if (control.epoch !== position.epoch || control.sequence !== position.sequence) {
        return yield* new ContentMigrationFailure({ reason: "conflict" });
    }

    return control;
});

const entryKey = (sequence: Revision) => `${ENTRY_PREFIX}${sequence.toString().padStart(16, "0")}`;

const decodeMarker = Schema.decodeUnknownEffect(ContentDecision);

/** Reads markers from `DECISION_PREFIXES[index]` onward into `decisions` until `take` are read. */
const scanDecisions = (
    storage: DurableObjectTransactionLike,
    take: MigrationPageSize,
    decisions: ContentDecision[],
    index: number,
    cursor: ContentDecisionPage["cursor"],
): Effect.Effect<ContentDecisionPage, ContentMigrationFailure> => {
    const prefix = DECISION_PREFIXES[index];

    if (prefix === undefined) return Effect.succeed({ decisions, cursor, complete: true });

    if (cursor !== null && cursor > prefix && !cursor.startsWith(prefix))
        return scanDecisions(storage, take, decisions, index + 1, cursor);

    return Effect.gen(function* () {
        const rows = yield* call(() =>
            storage.list<Schema.Json>({
                prefix,
                startAfter: cursor?.startsWith(prefix) ? cursor : undefined,
                limit: take - decisions.length,
            }),
        );

        const markers = yield* Effect.forEach(rows, ([key, value]) =>
            decodeMarker(value).pipe(
                Effect.tapError((error) =>
                    Effect.logWarning("ContentMigration.decisions failed", error._tag),
                ),
                Effect.mapError(() => new ContentMigrationFailure({ reason: "unavailable" })),
                Effect.filterOrFail(
                    (marker) => key === `${prefix}${marker.id}` && `${marker.decision}:` === prefix,
                    () => new ContentMigrationFailure({ reason: "unavailable" }),
                ),
            ),
        );

        decisions.push(...markers);
        const next = [...rows.keys()].at(-1) ?? cursor;

        if (decisions.length === take) return { decisions, cursor: next, complete: false };

        return yield* scanDecisions(storage, take, decisions, index + 1, next);
    });
};

const snapshot = Effect.fn("ContentMigration.snapshot")(function* (
    storage: DurableObjectTransactionLike,
) {
    const stored = yield* call(() => storage.get<Schema.Json>("state"));

    const state = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
            revision: Revision,
            publishedRevision: Revision,
            document: Schema.String,
            dirty: Schema.Boolean,
        }),
    )(Option.getOrUndefined(stored)).pipe(
        Effect.tapError((error) =>
            Effect.logWarning("ContentMigration.snapshot failed", error._tag),
        ),
        Effect.mapError(() => new ContentMigrationFailure({ reason: "unavailable" })),
    );

    const content = yield* decodeContentDocument(state.document).pipe(
        Effect.tapError((error) =>
            Effect.logWarning("ContentMigration.snapshot failed", error._tag),
        ),
        Effect.mapError(() => new ContentMigrationFailure({ reason: "unavailable" })),
    );

    return yield* decode(ContentSnapshot, {
        content,
        revision: state.revision,
        publishedRevision: state.publishedRevision,
    });
});

export class ContentSourceJournal {
    constructor(private readonly storage: DurableObjectStorageLike) {}

    /**
     * The Durable Object transaction makes the control check and dependent writes atomic.
     * Use its handle throughout: `this.storage` would bypass the transaction on KV storage.
     */
    private transaction<A>(
        effect: (txn: DurableObjectTransactionLike) => Effect.Effect<A, ContentMigrationFailure>,
    ) {
        // The body runs inside the native transaction callback, with this fiber's services.
        return Effect.context<never>().pipe(
            Effect.flatMap((context) =>
                call(() =>
                    this.storage.transaction((txn) => Effect.runPromiseWith(context)(effect(txn))),
                ),
            ),
        );
    }

    get isLegacy() {
        return readControl(this.storage).pipe(Effect.map(allowsLegacyWrites));
    }

    /** `decision` is the final decision marker this mutation adds, if any. */
    write<A>(
        mutation: (
            storage: DurableObjectTransactionLike,
        ) => Effect.Effect<A, ContentMigrationFailure>,
        decision = Option.none<ContentDecision>(),
    ) {
        return this.transaction((txn) =>
            Effect.gen(function* () {
                const control = yield* readControl(txn);

                if (!allowsLegacyWrites(control)) {
                    return yield* new ContentMigrationFailure({ reason: "fenced" });
                }

                const result = yield* mutation(txn);

                if (Option.isSome(control)) {
                    const sequence = control.value.sequence + 1;
                    const next = yield* snapshot(txn);
                    yield* call(() =>
                        txn.put(entryKey(sequence), {
                            epoch: control.value.epoch,
                            sequence,
                            snapshot: next,
                            decision: Option.getOrNull(decision),
                        } satisfies ContentMigrationRecord),
                    );
                    yield* call(() => txn.put(CONTROL_KEY, { ...control.value, sequence }));
                }

                return result;
            }),
        );
    }

    prepare(epoch: SourcePosition["epoch"]) {
        return this.transaction((txn) =>
            Effect.gen(function* () {
                if (!isPreparationEpoch(epoch)) {
                    return yield* new ContentMigrationFailure({ reason: "invalid" });
                }

                const existing = yield* readControl(txn);

                if (Option.isSome(existing)) {
                    if (existing.value.epoch !== epoch)
                        return yield* new ContentMigrationFailure({ reason: "conflict" });

                    const baseline = yield* call(() =>
                        txn.get<ContentMigrationRecord>(BASELINE_KEY),
                    );

                    if (Option.isNone(baseline))
                        return yield* new ContentMigrationFailure({ reason: "unavailable" });

                    return yield* decode(ContentMigrationRecord, baseline.value);
                }

                const baseline = {
                    epoch,
                    sequence: 0,
                    snapshot: yield* snapshot(txn),
                    decision: null,
                } satisfies ContentMigrationRecord;

                yield* call(() => txn.put(BASELINE_KEY, baseline));
                yield* call(() =>
                    txn.put(CONTROL_KEY, {
                        epoch,
                        sequence: 0,
                        mode: "legacy",
                    } satisfies ContentMigrationControl),
                );

                return baseline;
            }),
        );
    }

    readonly status = this.transaction((txn) =>
        Effect.gen(function* () {
            return {
                control: Option.getOrNull(yield* readControl(txn)),
                snapshot: yield* snapshot(txn),
            } satisfies ContentMigrationStatus;
        }),
    );

    readonly baseline = call(() => this.storage.get<ContentMigrationRecord>(BASELINE_KEY)).pipe(
        Effect.flatMap(
            Option.match({
                onNone: () => Effect.fail(new ContentMigrationFailure({ reason: "not-prepared" })),
                onSome: (record) => decode(ContentMigrationRecord, record),
            }),
        ),
    );

    entries(after: Revision, take: MigrationPageSize) {
        return this.transaction((txn) =>
            Effect.gen(function* () {
                if (!Number.isSafeInteger(after) || after < 0 || !isPageSize(take)) {
                    return yield* new ContentMigrationFailure({ reason: "invalid" });
                }

                const stored = yield* readControl(txn);

                if (Option.isNone(stored))
                    return yield* new ContentMigrationFailure({ reason: "not-prepared" });
                const control = stored.value;

                const rows = yield* call(() =>
                    txn.list<ContentMigrationRecord>({
                        prefix: ENTRY_PREFIX,
                        startAfter: entryKey(after),
                        limit: take,
                    }),
                );

                const entries = yield* Effect.forEach(rows, ([key, value], index) =>
                    decode(ContentMigrationRecord, value).pipe(
                        Effect.filterOrFail(
                            (record: ContentMigrationRecord) =>
                                record.epoch === control.epoch &&
                                key === entryKey(record.sequence) &&
                                record.sequence === after + index + 1,
                            () => new ContentMigrationFailure({ reason: "unavailable" }),
                        ),
                    ),
                );

                return { entries, sequence: control.sequence } satisfies ContentMigrationPage;
            }),
        );
    }

    /**
     * Pages the live decision markers. Markers are final and never removed, and
     * capture journals each new one, so a scan started after `prepare` plus the
     * journal entries covers every decision the frozen source can hold.
     */
    decisions(after: ContentDecisionPage["cursor"], take: MigrationPageSize) {
        return this.transaction((txn) =>
            Effect.gen(function* () {
                if (
                    (after !== null &&
                        !DECISION_PREFIXES.some((prefix) => after.startsWith(prefix))) ||
                    !isPageSize(take)
                )
                    return yield* new ContentMigrationFailure({ reason: "invalid" });

                if (Option.isNone(yield* readControl(txn)))
                    return yield* new ContentMigrationFailure({ reason: "not-prepared" });

                return yield* scanDecisions(txn, take, [], 0, after);
            }),
        );
    }

    fence(position: SourcePosition) {
        return this.transaction((txn) =>
            Effect.gen(function* () {
                const control = yield* controlAt(txn, position);
                const state = yield* snapshot(txn);

                if (state.publishedRevision !== state.revision)
                    return yield* new ContentMigrationFailure({ reason: "unavailable" });

                if (isLegacyMode(control.mode)) {
                    const fenced: ContentMigrationControl = { ...control, mode: "fenced" };
                    yield* call(() => txn.put(CONTROL_KEY, fenced));
                }

                return {
                    epoch: position.epoch,
                    sequence: position.sequence,
                    snapshot: state,
                    decision: null,
                } satisfies ContentMigrationRecord;
            }),
        );
    }

    complete(position: SourcePosition) {
        return this.transaction((txn) =>
            Effect.gen(function* () {
                const control = yield* controlAt(txn, position);

                if (isLegacyMode(control.mode)) {
                    return yield* new ContentMigrationFailure({ reason: "conflict" });
                }

                const completed: ContentMigrationControl = { ...control, mode: "domain" };
                yield* call(() => txn.put(CONTROL_KEY, completed));

                return completed;
            }),
        );
    }
}

export const sourceSnapshotMatches = Schema.toEquivalence(ContentSnapshot);
