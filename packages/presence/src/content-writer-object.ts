/**
 * The authoritative site-content writer: one Durable Object instance
 * (`ContentWriterController`, single stable object name `site-content`) that owns the
 * document and its revision counter, and projects every accepted change into
 * the public KV namespace the website reads.
 *
 * Invariants this class enforces:
 * - The DO's stored document is authoritative; KV is a read-only mirror.
 *   The DO document and revision are persisted BEFORE the projection, so a
 *   crash between the two leaves a `dirty` state that the alarm (or a
 *   repeated request) reconciles — never a lost approval.
 * - Every entry point — state reads, mutations, and the alarm — serializes
 *   through ONE semaphore permit, so bootstrap, reads, mutations and
 *   reconciliations can never interleave and a stale authority can never
 *   overwrite a newer one.
 * - `replace` is compare-and-swap on `revision` and may never change notes.
 * - Every authority commit stamps a strictly monotonic `updatedAt`.
 * - `publishedRevision` advances only when the projection of that exact
 *   revision has been accepted; projections never overlap on the wire, and
 *   every projection run re-reads the LATEST authority before writing, so a
 *   late write always reconciles the newest document.
 * - Rejection markers persist only `{id, decision}` in DO storage; rejected
 *   text never reaches site content or KV. A reject of a published id is
 *   answered `already-approved` — refused, never retroactively applied.
 * - Every failure response is a sanitized machine code; no diagnostic cause,
 *   no authenticated value, ever leaves this class.
 *
 * A KV projection that does not settle within {@link PROJECTION_TIMEOUT_MS}
 * counts as uncertain, with the alarm retrying — the caller never waits
 * unbounded and the write is never assumed failed.
 */
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { CONTENT_KEY } from "./config.ts";
import {
    DEFAULT_SITE_CONTENT,
    decodeContentDocument,
    MAX_NOTES,
    SiteContent,
} from "@artisann-port/portfolio-domain/content";
import type { ContentDecision } from "@artisann-port/portfolio-domain/content/content-state";
import {
    encodeContentDocument,
    PROJECTION_RETRY_MS,
    PROJECTION_TIMEOUT_MS,
    sameNoteContent,
    type ContentWriterAction,
    type ContentWriterErrorKind,
    type ContentWriterResult,
    type ContentWriterState,
    type ApproveAction,
    type ContentWriterEnv,
    type DeleteNoteAction,
    type DurableObjectStateLike,
    type ReplaceAction,
} from "./content-writer.ts";
import {
    ContentSourceJournal,
    ContentMigrationFailure,
    type ContentDecisionPage,
    type ContentMigrationResult,
} from "./content-migration-source.ts";
import type { EffectRunner } from "./effect-runner.ts";

/** Internal storage keys. Marker payloads hold only the id and the decision. */
const STATE_KEY = "state";

const REJECTION_MARKER_PREFIX = "rejected:";

const REJECTION_MARKER_TOMBSTONE = "rejected";

const DELETED_MARKER_PREFIX = "deleted:";

const DELETED_MARKER_TOMBSTONE = "deleted";

const equivalentNotes = Schema.toEquivalence(SiteContent.fields.notes);

/** The persisted form: the encoded document plus its projection bookkeeping. */
interface StoredState {
    readonly revision: number;
    /** The revision whose projection has actually been accepted by KV. */
    readonly publishedRevision: number;
    /** The authoritative document as encoded JSON text. */
    readonly document: string;
    /** `true` while the projection of `revision` is owed or uncertain. */
    readonly dirty: boolean;
}

/** The result of one bounded projection attempt. */
type Projection = "accepted" | "uncertain" | "failed";

type WriterOutcome = ContentWriterResult | { readonly error: ContentWriterErrorKind };

/**
 * A native storage or KV call rejected. Nothing catches it: like the defect it
 * replaces, it fails the whole invocation.
 */
class ContentWriterStorageFailure extends Schema.TaggedError<
    ContentWriterStorageFailure,
    { readonly brand: unique symbol }
>()("ContentWriterStorageFailure", { operation: Schema.String }) {}

function native<A>(operation: string, evaluate: () => Promise<A>) {
    return Effect.tryPromise({
        try: evaluate,
        catch: () => new ContentWriterStorageFailure({ operation }),
    });
}

/** A storage call inside a journal transaction, whose failures are migration failures. */
function transactional<A>(evaluate: () => Promise<A>) {
    return Effect.tryPromise({
        try: evaluate,
        catch: () => new ContentMigrationFailure({ reason: "unavailable" }),
    });
}

/**
 * A strictly increasing ISO timestamp for an authority commit: never equal to
 * or behind the document's previous `updatedAt`, whatever the clock does.
 */
function nextUpdatedAt(previous: Option.Option<string>, now: number): string {
    const previousMs = Option.match(previous, {
        onNone: () => Number.NEGATIVE_INFINITY,
        onSome: Date.parse,
    });

    const ms = Number.isNaN(previousMs) || now > previousMs ? now : previousMs + 1;

    return DateTime.formatIso(DateTime.makeUnsafe(ms));
}

export class ContentWriterController {
    private canonicalDocument = Option.none<string>();
    private readonly lock = Semaphore.makeUnsafe(1);
    private readonly journal: ContentSourceJournal;
    /**
     * The native KV write currently in flight, if any. A projection attempt
     * never starts while a previous one is unsettled, whatever its response
     * deadline said.
     */
    private inFlightWrite = Option.none<Promise<"accepted" | "failed">>();

    constructor(
        private readonly doState: DurableObjectStateLike,
        private readonly env: ContentWriterEnv,
        private readonly runPromise: EffectRunner,
    ) {
        this.journal = new ContentSourceJournal(doState.storage);
    }

    private run<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
        return this.runPromise(this.lock.withPermits(1)(effect));
    }

    private migration<A, E>(effect: Effect.Effect<A, E>): Promise<ContentMigrationResult<A>> {
        return this.run(
            effect.pipe(
                Effect.map((value): ContentMigrationResult<A> => ({ ok: true, value })),
                Effect.catchIf(Schema.is(ContentMigrationFailure), (failure) =>
                    Effect.succeed<ContentMigrationResult<A>>({
                        ok: false,
                        reason: failure.reason,
                    }),
                ),
            ),
        );
    }

    getState(): Promise<ContentWriterState> {
        return this.run(this.serveState());
    }

    migrationPrepare(epoch: string) {
        return this.migration(
            Effect.gen({ self: this }, function* () {
                yield* this.ensureState();

                return yield* this.journal.prepare(epoch);
            }),
        );
    }

    migrationStatus() {
        return this.migration(
            Effect.gen({ self: this }, function* () {
                yield* this.ensureState();

                return yield* this.journal.status;
            }),
        );
    }

    migrationBaseline() {
        return this.migration(this.journal.baseline);
    }

    migrationEntries(after: number, take: number) {
        return this.migration(this.journal.entries(after, take));
    }

    migrationDecisions(after: ContentDecisionPage["cursor"], take: number) {
        return this.migration(this.journal.decisions(after, take));
    }

    migrationFence(epoch: string, sequence: number) {
        return this.migration(
            Effect.gen({ self: this }, function* () {
                yield* this.pump();
                const current = yield* this.readStored();

                if (
                    Option.isNone(current) ||
                    current.value.dirty ||
                    Option.isSome(this.inFlightWrite)
                ) {
                    return yield* new ContentMigrationFailure({ reason: "unavailable" });
                }

                return yield* this.journal.fence(epoch, sequence);
            }),
        );
    }

    migrationComplete(epoch: string, sequence: number) {
        return this.migration(this.journal.complete(epoch, sequence));
    }

    apply(action: ContentWriterAction): Promise<WriterOutcome> {
        return this.run(this.applyAction(action)).catch(() => error("unavailable"));
    }

    /** Alarm invocation: reconcile the owed projection under the same lock. */
    alarm(): Promise<void> {
        return this.run(this.pump());
    }

    private serveState() {
        return Effect.gen({ self: this }, function* () {
            const stored = yield* this.ensureState();

            return yield* this.toWriterState(stored);
        });
    }

    private applyAction(action: ContentWriterAction) {
        return Effect.gen({ self: this }, function* () {
            if (!(yield* this.journal.isLegacy)) return error("unavailable");

            if (action.action === "replace") return yield* this.replace(action);

            if (action.action === "approve") return yield* this.approve(action);

            if (action.action === "delete") return yield* this.deleteNote(action);

            return yield* this.reject(action);
        });
    }

    /** CAS whole-document replace. Notes are preserved exactly, or refused. */
    private replace(action: ReplaceAction) {
        return Effect.gen({ self: this }, function* () {
            const stored = yield* this.ensureState();

            if (action.revision !== stored.revision) return error("conflict");
            const current = yield* this.decode(stored.document);

            if (!equivalentNotes(action.content.notes, current.notes)) {
                // The notes list belongs to the moderation flow alone; a CMS edit
                // that would alter it is a caller bug, not a partial write.
                return error("validation");
            }

            const now = yield* Clock.currentTimeMillis;

            const document = yield* this.encode({
                ...action.content,
                updatedAt: nextUpdatedAt(Option.fromNullOr(current.updatedAt), now),
            });

            return yield* this.commit(
                {
                    revision: stored.revision + 1,
                    publishedRevision: stored.publishedRevision,
                    document,
                    dirty: true,
                },
                "updated",
            );
        });
    }

    private approve(action: ApproveAction) {
        return Effect.gen({ self: this }, function* () {
            const stored = yield* this.ensureState();

            const marker = yield* native("storage.get", () =>
                this.doState.storage.get<{
                    readonly id: string;
                    readonly decision: string;
                }>(REJECTION_MARKER_PREFIX + action.id),
            );

            if (Option.isSome(marker)) {
                // A rejected submission is final: answered without publishing,
                // without mutating anything.
                return yield* this.respond("already-rejected", stored);
            }

            const deleted = yield* native("storage.get", () =>
                this.doState.storage.get<{
                    readonly id: string;
                    readonly decision: string;
                }>(DELETED_MARKER_PREFIX + action.id),
            );

            if (Option.isSome(deleted)) {
                // A deleted note is final: a stale or retried approval of its id
                // must never append it back to the document.
                return yield* this.respond("not-found", stored);
            }

            const content = yield* this.decode(stored.document);
            const existing = content.notes.find((note) => note.id === action.id);

            if (existing !== undefined) {
                if (!sameNoteContent(existing, action)) return error("validation");

                // Publication state is only claimed once the mirror is confirmed:
                // a failed or uncertain projection keeps the decision pending.
                if (stored.dirty) {
                    yield* this.pump();
                    const after = yield* this.readStored();

                    if (Option.isNone(after) || after.value.dirty) return error("unavailable");
                }

                const latest = yield* this.readStored();

                return yield* this.respond(
                    "already-approved",
                    Option.getOrElse(latest, () => stored),
                );
            }

            if (content.notes.length >= MAX_NOTES) {
                // Capacity is reported, never silently evicted: the submission
                // stays pending in the Discord inbox.
                return error("capacity");
            }

            const now = yield* Clock.currentTimeMillis;

            const document = yield* this.encode({
                ...content,
                notes: [
                    ...content.notes,
                    {
                        id: action.id,
                        name: action.name,
                        body: action.body,
                        submittedAt: action.submittedAt,
                        approvedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
                    },
                ],
                updatedAt: nextUpdatedAt(Option.fromNullOr(content.updatedAt), now),
            });

            return yield* this.commit(
                {
                    revision: stored.revision + 1,
                    publishedRevision: stored.publishedRevision,
                    document,
                    dirty: true,
                },
                "approved",
            );
        });
    }

    private deleteNote(action: DeleteNoteAction) {
        return Effect.gen({ self: this }, function* () {
            const stored = yield* this.ensureState();
            const content = yield* this.decode(stored.document);

            if (!content.notes.some((note) => note.id === action.id)) {
                // A prior deletion may still be visible in the unconfirmed mirror.
                if (stored.dirty) return error("unavailable");

                return yield* this.respond("not-found", stored);
            }

            const now = yield* Clock.currentTimeMillis;

            const document = yield* this.encode({
                ...content,
                notes: content.notes.filter((note) => note.id !== action.id),
                updatedAt: nextUpdatedAt(Option.fromNullOr(content.updatedAt), now),
            });

            const result = yield* this.commit(
                {
                    revision: stored.revision + 1,
                    publishedRevision: stored.publishedRevision,
                    document,
                    dirty: true,
                },
                "deleted",
                Option.some({ id: action.id }),
            );

            return result;
        });
    }

    private reject(action: { action: "reject"; id: string }) {
        return Effect.gen({ self: this }, function* () {
            const stored = yield* this.ensureState();

            const marker = yield* native("storage.get", () =>
                this.doState.storage.get<{
                    readonly id: string;
                    readonly decision: string;
                }>(REJECTION_MARKER_PREFIX + action.id),
            );

            if (Option.isSome(marker)) {
                return yield* this.respond("already-rejected", stored);
            }

            const content = yield* this.decode(stored.document);

            if (content.notes.some((note) => note.id === action.id)) {
                // Authoritative content wins over any stale interaction: the
                // review message may have been updated already. Refused as a
                // success outcome, never retroactively applied.
                if (stored.dirty) return error("unavailable");

                return yield* this.respond("already-approved", stored);
            }

            const rejection: ContentDecision = { id: action.id, decision: "rejected" };

            // Persist only the decision — never the visitor text.
            yield* this.journal.write(
                (storage) =>
                    transactional(() =>
                        storage.put(REJECTION_MARKER_PREFIX + action.id, {
                            id: action.id,
                            decision: REJECTION_MARKER_TOMBSTONE,
                        }),
                    ),
                Option.some(rejection),
            );

            return yield* this.respond("rejected", stored);
        });
    }

    /**
     * Persist the authoritative state first, then run the projection pump.
     * The mutation is durable either way; only a confirmed mirror lets the
     * success outcome be claimed, otherwise the caller sees 503.
     */
    private commit(
        next: StoredState,
        outcome: "updated" | "approved" | "deleted",
        deletion = Option.none<{ readonly id: string }>(),
    ) {
        return Effect.gen({ self: this }, function* () {
            // Arm recovery before committing authority: termination between the
            // durable write and the projection must not strand an approved note.
            const due = (yield* Clock.currentTimeMillis) + PROJECTION_RETRY_MS;
            const alarm = yield* native("storage.getAlarm", () => this.doState.storage.getAlarm());

            if (Option.isNone(alarm) || alarm.value > due) {
                yield* native("storage.setAlarm", () => this.doState.storage.setAlarm(due));
            }

            yield* this.journal.write(
                (storage) =>
                    Effect.gen(function* () {
                        yield* transactional(() => storage.put(STATE_KEY, next));

                        if (Option.isSome(deletion)) {
                            yield* transactional(() =>
                                storage.put(DELETED_MARKER_PREFIX + deletion.value.id, {
                                    id: deletion.value.id,
                                    decision: DELETED_MARKER_TOMBSTONE,
                                }),
                            );
                        }
                    }),
                Option.map(deletion, ({ id }): ContentDecision => ({ id, decision: "deleted" })),
            );
            yield* this.pump();
            const stored = yield* this.readStored();

            if (Option.isNone(stored) || stored.value.dirty) return error("unavailable");

            return yield* this.respond(outcome, stored.value);
        });
    }

    /**
     * Reconcile the KV mirror with the current authority.
     *
     * Re-reads stored authority so whichever invocation gets the lock next —
     * alarm, repeated approval, or a later mutation — always projects the
     * LATEST document. A projection is never started while an earlier native
     * write is still unsettled. One attempt runs per invocation; uncertain or
     * failed writes arm the alarm instead of looping in-memory.
     */
    private pump() {
        return Effect.gen({ self: this }, function* () {
            if (!(yield* this.journal.isLegacy)) return;

            if (Option.isSome(this.inFlightWrite)) {
                const pending = yield* this.awaitProjection(this.inFlightWrite.value);

                if (pending === "uncertain") {
                    const retryAt = (yield* Clock.currentTimeMillis) + PROJECTION_RETRY_MS;
                    yield* native("storage.setAlarm", () => this.doState.storage.setAlarm(retryAt));

                    return;
                }
            }

            this.inFlightWrite = Option.none();
            const stored = yield* this.readStored();

            if (Option.isNone(stored) || !stored.value.dirty) return;
            const owed = stored.value;
            const outcome = yield* this.attemptProjection(owed.document);

            if (outcome === "accepted") {
                yield* this.persist({
                    revision: owed.revision,
                    publishedRevision: owed.revision,
                    document: owed.document,
                    dirty: false,
                });
                this.inFlightWrite = Option.none();

                return;
            }

            const retryAt =
                (yield* Clock.currentTimeMillis) +
                (outcome === "failed" ? PROJECTION_RETRY_MS : PROJECTION_RETRY_MS * 4);

            yield* native("storage.setAlarm", () => this.doState.storage.setAlarm(retryAt));
        });
    }

    /**
     * One bounded projection attempt. On `uncertain` the native write stays
     * referenced in {@link inFlightWrite}; the next pump run waits for it to
     * settle before issuing anything else.
     */
    private attemptProjection(document: string) {
        const write = this.env.PRESENCE_KV.put(CONTENT_KEY, document);

        // `then` already normalizes rejection, so the in-flight reference can
        // be awaited safely at any later time.
        const settled = write.then(
            () => "accepted" as const,
            () => "failed" as const,
        );

        this.inFlightWrite = Option.some(settled);

        return this.awaitProjection(settled);
    }

    private awaitProjection(write: Promise<Projection>) {
        return native("kv.put", () => write).pipe(
            Effect.timeoutOrElse({
                duration: PROJECTION_TIMEOUT_MS,
                orElse: () => Effect.succeed("uncertain" as const),
            }),
        );
    }

    private readStored() {
        return Effect.gen({ self: this }, function* () {
            const stored = yield* native("storage.get", () =>
                this.doState.storage.get<StoredState>(STATE_KEY),
            );

            if (
                Option.isSome(stored) &&
                !Option.contains(this.canonicalDocument, stored.value.document)
            ) {
                // Decode legacy records before touching them so malformed
                // authority data fails closed. Re-encode only the document; the
                // revision, publication marker, dirty bit, and rejection markers
                // remain unchanged.
                const canonical = yield* this.encode(yield* this.decode(stored.value.document));

                if (canonical !== stored.value.document) {
                    const migrated = { ...stored.value, document: canonical };
                    yield* this.persist(migrated);
                    this.canonicalDocument = Option.some(canonical);

                    return Option.some(migrated);
                }

                this.canonicalDocument = Option.some(canonical);
            }

            return stored;
        });
    }

    private ensureState() {
        return Effect.gen({ self: this }, function* () {
            const stored = yield* this.readStored();

            if (Option.isSome(stored)) return stored.value;
            // Bootstrap: adopt whatever KV holds as revision 1 — that projection
            // is already published by definition. Runs under the lock, so no
            // mutation can interleave with the adopt.
            const existing = yield* native("kv.get", () => this.env.PRESENCE_KV.get(CONTENT_KEY));

            // KV is also a legacy storage boundary. Validate and canonicalize it
            // before persisting the bootstrap record; a malformed value must not
            // be replaced by defaults.
            const content = Option.isNone(existing)
                ? DEFAULT_SITE_CONTENT
                : yield* this.decode(existing.value);

            const document = yield* this.encode(content);

            const fresh: StoredState = {
                revision: 1,
                publishedRevision: 1,
                document,
                dirty: false,
            };

            yield* this.persist(fresh);

            return fresh;
        });
    }

    private persist(state: StoredState) {
        return this.journal.write((storage) => transactional(() => storage.put(STATE_KEY, state)));
    }

    private toWriterState(stored: StoredState) {
        return this.decode(stored.document).pipe(
            Effect.map((content) => ({
                revision: stored.revision,
                content,
                publishedRevision: stored.publishedRevision,
            })),
        );
    }

    private decode(document: string) {
        // Corrupt authority data fails the native call. The service maps it
        // to an unavailable result, never to defaults.
        return decodeContentDocument(document);
    }

    private encode(content: SiteContent) {
        return encodeContentDocument(content);
    }

    private respond(outcome: ContentWriterResult["outcome"], stored: StoredState) {
        return this.toWriterState(stored).pipe(Effect.map((state) => ({ outcome, state })));
    }
}

function error(kind: ContentWriterErrorKind) {
    return { error: kind };
}
