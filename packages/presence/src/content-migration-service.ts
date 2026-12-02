import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CurrentPortfolioActor } from "@artisann-port/portfolio-domain/portfolio-actor.context";
import { SiteContentAggregate } from "@artisann-port/portfolio-domain/content/site-content.aggregate";
import { SITE_CONTENT_ID } from "@artisann-port/portfolio-domain/content/site-content.id";
import {
    ContentState,
    type ContentDecision,
    type SourcePosition,
} from "@artisann-port/portfolio-domain/content/content-state";
import { ImportContent } from "@artisann-port/portfolio-domain/content/import-content.command";
import { RecordDecisionImport } from "@artisann-port/portfolio-domain/content/import-decisions.command";
import { NoteReview } from "@artisann-port/portfolio-domain/notes/note-review.aggregate";
import { ImportNoteDecision } from "@artisann-port/portfolio-domain/notes/import-note-decision.command";
import { ActivateContent } from "@artisann-port/portfolio-domain/content/activate-content.command";
import { CmsBindings } from "./cms-service.ts";
import {
    ContentDecisionPage,
    ContentMigrationControl,
    ContentMigrationFailure,
    ContentMigrationPage,
    ContentMigrationRecord,
    ContentMigrationStatus,
    contentMigrationResult,
    MigrationPageSize,
    sourceSnapshotMatches,
    type ContentMigrationResult,
} from "./content-migration-source.ts";

export const PortfolioMigrationStatus = Schema.Struct({
    source: ContentMigrationStatus,
    target: ContentState,
    converged: Schema.Boolean,
});

export type PortfolioMigrationStatus = typeof PortfolioMigrationStatus.Type;

function native<A, I>(schema: Schema.Codec<A, I>, run: () => Promise<ContentMigrationResult<I>>) {
    const unavailable = () => new ContentMigrationFailure({ reason: "unavailable" });

    return Effect.tryPromise({ try: run, catch: unavailable }).pipe(
        Effect.flatMap((result) =>
            Schema.decodeUnknownEffect(contentMigrationResult(schema))(result).pipe(
                Effect.mapError(unavailable),
            ),
        ),
        Effect.flatMap((result) =>
            result.ok
                ? Effect.succeed(result.value)
                : Effect.fail(new ContentMigrationFailure({ reason: result.reason })),
        ),
        Effect.timeoutOrElse({
            duration: "15 seconds",
            orElse: () => Effect.fail(unavailable()),
        }),
    );
}

export class PortfolioMigration extends Context.Service<
    PortfolioMigration,
    {
        readonly prepare: (
            epoch: SourcePosition["epoch"],
        ) => Effect.Effect<PortfolioMigrationStatus, ContentMigrationFailure>;
        readonly importPage: (
            take: MigrationPageSize,
        ) => Effect.Effect<PortfolioMigrationStatus, ContentMigrationFailure>;
        readonly status: Effect.Effect<PortfolioMigrationStatus, ContentMigrationFailure>;
        readonly exportPage: (
            after: SourcePosition["sequence"],
            take: MigrationPageSize,
        ) => Effect.Effect<ContentMigrationPage, ContentMigrationFailure>;
        readonly handoff: Effect.Effect<PortfolioMigrationStatus, ContentMigrationFailure>;
    }
>()("Portfolio/Migration", {
    make: Effect.gen(function* () {
        const { writer } = yield* CmsBindings;
        const content = yield* SiteContentAggregate;
        const reviews = yield* NoteReview;
        const failure = () => new ContentMigrationFailure({ reason: "unavailable" });

        const status = Effect.gen(function* () {
            const source = yield* native(ContentMigrationStatus, () => writer.migrationStatus());
            const target = yield* content.state(SITE_CONTENT_ID);

            const converged =
                source.control !== null &&
                source.control.epoch === target.sourceEpoch &&
                source.control.sequence === target.sourceSequence &&
                target.decisionsImported &&
                sourceSnapshotMatches(source.snapshot, target);

            return { source, target, converged } satisfies PortfolioMigrationStatus;
        }).pipe(
            Effect.catchDefect(() => Effect.fail(failure())),
            Effect.withSpan("PortfolioMigration.status"),
        );

        const importDecision = Effect.fn("PortfolioMigration.importDecision")(function* (
            epoch: SourcePosition["epoch"],
            { id, decision }: ContentDecision,
        ) {
            yield* reviews
                .send(id, new ImportNoteDecision({ decision }), {
                    commandId: `legacy:${epoch}:${decision}:${id}`,
                })
                .pipe(
                    Effect.provideService(CurrentPortfolioActor, "migration"),
                    Effect.tapError((error) =>
                        Effect.logWarning("PortfolioMigration.importDecision failed", error._tag),
                    ),
                    Effect.mapError(() => new ContentMigrationFailure({ reason: "conflict" })),
                );
            const review = yield* reviews.state(id);

            // NoteReview records each final decision under a flag of the same name.
            if (!review[decision])
                return yield* new ContentMigrationFailure({ reason: "conflict" });
        });

        /** One bounded page of the decisions present before capture began. */
        const importDecisionPage = Effect.fn("PortfolioMigration.importDecisionPage")(function* (
            epoch: SourcePosition["epoch"],
            cursor: Option.Option<string>,
            take: MigrationPageSize,
        ) {
            const page = yield* native(ContentDecisionPage, () =>
                writer.migrationDecisions(Option.getOrNull(cursor), take),
            );

            yield* Effect.forEach(page.decisions, (decision) => importDecision(epoch, decision), {
                discard: true,
            });
            yield* content
                .send(
                    SITE_CONTENT_ID,
                    new RecordDecisionImport({
                        epoch,
                        cursor: page.cursor,
                        complete: page.complete,
                    }),
                    {
                        commandId: `legacy:${epoch}:decisions:${page.cursor ?? ""}:${page.complete}`,
                    },
                )
                .pipe(
                    Effect.provideService(CurrentPortfolioActor, "migration"),
                    Effect.tapError((error) =>
                        Effect.logWarning(
                            "PortfolioMigration.importDecisionPage failed",
                            error._tag,
                        ),
                    ),
                    Effect.mapError(() => new ContentMigrationFailure({ reason: "conflict" })),
                );
        });

        const importRecord = Effect.fn("PortfolioMigration.importRecord")(function* (
            record: ContentMigrationRecord,
        ) {
            if (record.decision !== null) yield* importDecision(record.epoch, record.decision);
            yield* content
                .send(
                    SITE_CONTENT_ID,
                    new ImportContent({
                        snapshot: record.snapshot,
                        epoch: record.epoch,
                        sequence: record.sequence,
                    }),
                    {
                        commandId: `legacy:${record.epoch}:${record.sequence}`,
                    },
                )
                .pipe(
                    Effect.provideService(CurrentPortfolioActor, "migration"),
                    Effect.tapError((error) =>
                        Effect.logWarning("PortfolioMigration.importRecord failed", error._tag),
                    ),
                    Effect.mapError(() => new ContentMigrationFailure({ reason: "conflict" })),
                );
            const target = yield* content.state(SITE_CONTENT_ID);

            if (
                target.sourceEpoch !== record.epoch ||
                target.sourceSequence < record.sequence ||
                (target.sourceSequence === record.sequence &&
                    !sourceSnapshotMatches(record.snapshot, target))
            )
                return yield* new ContentMigrationFailure({ reason: "conflict" });
        });

        const prepare = Effect.fn("PortfolioMigration.prepare")(
            function* (epoch: SourcePosition["epoch"]) {
                const baseline = yield* native(ContentMigrationRecord, () =>
                    writer.migrationPrepare(epoch),
                );

                const target = yield* content.state(SITE_CONTENT_ID);

                if (!target.active && target.sourceEpoch === null) yield* importRecord(baseline);

                if (target.sourceEpoch !== null && target.sourceEpoch !== epoch)
                    return yield* new ContentMigrationFailure({ reason: "conflict" });
                const imported = yield* content.state(SITE_CONTENT_ID);

                if (!imported.active && !imported.decisionsImported)
                    yield* importDecisionPage(
                        epoch,
                        Option.fromNullOr(imported.decisionCursor),
                        100,
                    );

                return yield* status;
            },
            Effect.catchDefect(() => Effect.fail(failure())),
        );

        const importPage = Effect.fn("PortfolioMigration.importPage")(
            function* (take: MigrationPageSize) {
                yield* Schema.decodeEffect(MigrationPageSize)(take).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("PortfolioMigration.importPage failed", error._tag),
                    ),
                    Effect.mapError(() => new ContentMigrationFailure({ reason: "invalid" })),
                );
                const current = yield* status;

                if (current.source.control === null)
                    return yield* new ContentMigrationFailure({ reason: "not-prepared" });

                if (current.target.active || current.source.control.mode !== "legacy")
                    return yield* new ContentMigrationFailure({ reason: "fenced" });

                if (current.target.sourceEpoch === null) {
                    const baseline = yield* native(ContentMigrationRecord, () =>
                        writer.migrationBaseline(),
                    );

                    yield* importRecord(baseline);
                }

                const target = yield* content.state(SITE_CONTENT_ID);

                if (!target.decisionsImported) {
                    yield* importDecisionPage(
                        current.source.control.epoch,
                        Option.fromNullOr(target.decisionCursor),
                        take,
                    );

                    return yield* status;
                }

                const page = yield* native(ContentMigrationPage, () =>
                    writer.migrationEntries(target.sourceSequence, take),
                );

                yield* Effect.forEach(page.entries, importRecord, { discard: true });

                return yield* status;
            },
            Effect.catchDefect(() => Effect.fail(failure())),
        );

        const exportPage = Effect.fn("PortfolioMigration.exportPage")(function* (
            after: SourcePosition["sequence"],
            take: MigrationPageSize,
        ) {
            return yield* native(ContentMigrationPage, () => writer.migrationEntries(after, take));
        });

        const handoff = Effect.gen(function* () {
            const current = yield* status;
            const control = current.source.control;

            if (control === null)
                return yield* new ContentMigrationFailure({ reason: "not-prepared" });

            if (current.target.active) {
                if (
                    current.target.sourceEpoch !== control.epoch ||
                    current.target.sourceSequence !== control.sequence
                )
                    return yield* new ContentMigrationFailure({ reason: "conflict" });
                yield* native(ContentMigrationControl, () =>
                    writer.migrationComplete(control.epoch, control.sequence),
                );

                return yield* status;
            }

            if (!current.converged)
                return yield* new ContentMigrationFailure({ reason: "conflict" });

            const frozen = yield* native(ContentMigrationRecord, () =>
                writer.migrationFence(control.epoch, control.sequence),
            );

            const target = yield* content.state(SITE_CONTENT_ID);

            if (
                !sourceSnapshotMatches(frozen.snapshot, target) ||
                target.sourceEpoch !== frozen.epoch ||
                target.sourceSequence !== frozen.sequence
            )
                return yield* new ContentMigrationFailure({ reason: "conflict" });
            yield* content
                .send(
                    SITE_CONTENT_ID,
                    new ActivateContent({ epoch: frozen.epoch, sequence: frozen.sequence }),
                    {
                        commandId: `handoff:${frozen.epoch}:${frozen.sequence}`,
                    },
                )
                .pipe(
                    Effect.provideService(CurrentPortfolioActor, "migration"),
                    Effect.tapError((error) =>
                        Effect.logWarning("PortfolioMigration.handoff failed", error._tag),
                    ),
                    Effect.mapError(() => new ContentMigrationFailure({ reason: "conflict" })),
                );
            yield* native(ContentMigrationControl, () =>
                writer.migrationComplete(frozen.epoch, frozen.sequence),
            );

            return yield* status;
        }).pipe(
            Effect.catchDefect(() => Effect.fail(failure())),
            Effect.withSpan("PortfolioMigration.handoff"),
        );

        return { prepare, importPage, status, exportPage, handoff };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}

export const PortfolioMigrationLive = PortfolioMigration.layer;
