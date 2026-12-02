/**
 * The authoritative site-content writer: one Durable Object instance
 * (`ContentWriter`, single stable object name `site-content`) that owns the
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
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { CONTENT_KEY } from "./config.ts";
import {
    DEFAULT_SITE_CONTENT,
    decodeContentDocument,
    MAX_NOTES,
    SiteContent,
} from "@artisann-port/portfolio-domain/content";
import type {
    ContentDecision,
    SourcePosition,
} from "@artisann-port/portfolio-domain/content/content-state";
import {
    ContentWriterErrorKind,
    encodeContentDocument,
    PROJECTION_RETRY_MS,
    PROJECTION_TIMEOUT_MS,
    sameNoteContent,
    type ContentWriterAction,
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

const STATE_KEY = "state";

/** A final decision on a note, recorded as a storage marker. */
type MarkedDecision = "rejected" | "deleted";

/** A persisted decision marker: only the note id and the decision, never the note text. */
interface DecisionMarker {
    readonly id: string;
    readonly decision: string;
}

/** The storage key of one note's marker for one decision: `<decision>:<id>`. */
const markerKey = (decision: MarkedDecision, id: string) => `${decision}:${id}`;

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

/** The `ContentWriterRpc.apply` wire answer. */
type WriterAnswer = ContentWriterResult | { readonly error: ContentWriterErrorKind };

/**
 * A native storage or KV call rejected. It fails the whole invocation; `apply`
 * logs it and answers `unavailable`.
 */
class ContentWriterStorageFailure extends Schema.TaggedError<
    ContentWriterStorageFailure,
    { readonly brand: unique symbol }
>()("ContentWriterStorageFailure", { operation: Schema.String }) {}

/** An action the writer refuses. Only the RPC answer turns it into `{ error: kind }`. */
class ContentWriterRefusal extends Schema.TaggedError<
    ContentWriterRefusal,
    { readonly brand: unique symbol }
>()("ContentWriterRefusal", { kind: ContentWriterErrorKind }) {}

/**
 * Protocol encoder for `ContentWriterRpc.apply`, the only place an action's failure becomes
 * a value. Durable Object RPC keeps only an error's message, so the wire answer carries the
 * failure, byte-identical to the contract: a refusal as its own kind, anything else as
 * `unavailable`. Failures are logged by tag only, since a cause can hold unpublished note
 * text.
 */
function encodeWriterRpcAnswer(
    action: Effect.Effect<
        ContentWriterResult,
        | ContentWriterRefusal
        | ContentWriterStorageFailure
        | ContentMigrationFailure
        | Schema.SchemaError
    >,
): Effect.Effect<WriterAnswer> {
    return action.pipe(
        Effect.tapError((failure) => Effect.logWarning("ContentWriter.apply failed", failure._tag)),
        Effect.tapDefect(() => Effect.logError("ContentWriter.apply defect")),
        Effect.matchCause({
            onSuccess: (result): WriterAnswer => result,
            onFailure: (cause): WriterAnswer => ({
                error: Option.match(
                    Option.filter(Cause.findErrorOption(cause), Schema.is(ContentWriterRefusal)),
                    { onNone: () => "unavailable", onSome: (refusal) => refusal.kind },
                ),
            }),
        }),
    );
}

/**
 * Protocol encoder for the `ContentMigrationSource` migration calls, the only place a
 * migration failure becomes a value: a migration refusal travels as `{ ok: false, reason }`,
 * and any other failure rejects the call.
 */
function encodeMigrationRpcAnswer<A, E>(call: Effect.Effect<A, E>) {
    return call.pipe(
        Effect.map((value): ContentMigrationResult<A> => ({ ok: true, value })),
        Effect.catchIf(Schema.is(ContentMigrationFailure), (failure) =>
            Effect.logWarning("ContentWriter.migration refused", failure.reason).pipe(
                Effect.as<ContentMigrationResult<A>>({ ok: false, reason: failure.reason }),
            ),
        ),
    );
}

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

/** A KV projection that did not settle before its deadline; the alarm retries it. */
class ProjectionUnsettled extends Schema.TaggedError<
    ProjectionUnsettled,
    { readonly brand: unique symbol }
>()("ProjectionUnsettled", {}) {}

/** Waits for a native KV write until {@link PROJECTION_TIMEOUT_MS}. */
function settleWithin(write: Promise<void>) {
    return native("kv.put", () => write).pipe(
        Effect.timeoutOrElse({
            duration: PROJECTION_TIMEOUT_MS,
            orElse: () => Effect.fail(new ProjectionUnsettled()),
        }),
    );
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

/**
 * What hosts a content writer: its Durable Object state, the KV binding it projects into,
 * and the runner its effects execute on. Workerd hosts it on a native `DurableObject`; tests
 * host it on in-memory storage fakes.
 */
export interface ContentWriterHost {
    readonly writerState: DurableObjectStateLike;
    readonly writerEnv: ContentWriterEnv;
    readonly runEffect: EffectRunner;
}

/**
 * The content writer's RPC methods, added to a host class. Workerd exposes RPC only through
 * prototype methods of a `DurableObject` subclass, so the methods must live on the native
 * class's own prototype chain; everything internal is `#private`, which RPC never exposes.
 * TypeScript requires a mixin base constructor to take `any[]`.
 */
export const ContentWriterBehavior = <Base extends new (...args: any[]) => ContentWriterHost>(
    Base: Base,
) =>
    class extends Base {
        #canonicalDocument = Option.none<string>();
        readonly #lock = Semaphore.makeUnsafe(1);
        readonly #journal = new ContentSourceJournal(this.writerState.storage);
        /**
         * The native KV write currently in flight, if any. A projection attempt
         * never starts while a previous one is unsettled, whatever its response
         * deadline said.
         */
        #inFlightWrite = Option.none<Promise<void>>();

        #run<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
            return this.runEffect(this.#lock.withPermits(1)(effect));
        }

        getState(): Promise<ContentWriterState> {
            return this.#run(
                Effect.gen({ self: this }, function* () {
                    return yield* this.#toWriterState(yield* this.#ensureState());
                }),
            );
        }

        migrationPrepare(epoch: SourcePosition["epoch"]) {
            return this.#run(
                encodeMigrationRpcAnswer(
                    Effect.gen({ self: this }, function* () {
                        yield* this.#ensureState();

                        return yield* this.#journal.prepare(epoch);
                    }),
                ),
            );
        }

        migrationStatus() {
            return this.#run(
                encodeMigrationRpcAnswer(
                    Effect.gen({ self: this }, function* () {
                        yield* this.#ensureState();

                        return yield* this.#journal.status;
                    }),
                ),
            );
        }

        migrationBaseline() {
            return this.#run(encodeMigrationRpcAnswer(this.#journal.baseline));
        }

        migrationEntries(after: SourcePosition["sequence"], take: number) {
            return this.#run(encodeMigrationRpcAnswer(this.#journal.entries(after, take)));
        }

        migrationDecisions(after: ContentDecisionPage["cursor"], take: number) {
            return this.#run(encodeMigrationRpcAnswer(this.#journal.decisions(after, take)));
        }

        migrationFence(epoch: SourcePosition["epoch"], sequence: SourcePosition["sequence"]) {
            return this.#run(
                encodeMigrationRpcAnswer(
                    Effect.gen({ self: this }, function* () {
                        yield* this.#pump();
                        const current = yield* this.#readStored();

                        if (
                            Option.isNone(current) ||
                            current.value.dirty ||
                            Option.isSome(this.#inFlightWrite)
                        ) {
                            return yield* new ContentMigrationFailure({ reason: "unavailable" });
                        }

                        return yield* this.#journal.fence(epoch, sequence);
                    }),
                ),
            );
        }

        migrationComplete(epoch: SourcePosition["epoch"], sequence: SourcePosition["sequence"]) {
            return this.#run(encodeMigrationRpcAnswer(this.#journal.complete(epoch, sequence)));
        }

        apply(action: ContentWriterAction): Promise<WriterAnswer> {
            return this.#run(encodeWriterRpcAnswer(this.#applyAction(action)));
        }

        /** Alarm invocation: reconcile the owed projection under the same lock. */
        alarm(): Promise<void> {
            return this.#run(this.#pump());
        }

        #applyAction(action: ContentWriterAction) {
            return Effect.gen({ self: this }, function* () {
                if (!(yield* this.#journal.isLegacy))
                    return yield* new ContentWriterRefusal({ kind: "unavailable" });

                if (action.action === "replace") return yield* this.#replace(action);

                if (action.action === "approve") return yield* this.#approve(action);

                if (action.action === "delete") return yield* this.#deleteNote(action);

                return yield* this.#reject(action);
            });
        }

        /** CAS whole-document replace. Notes are preserved exactly, or refused. */
        #replace(action: ReplaceAction) {
            return Effect.gen({ self: this }, function* () {
                const stored = yield* this.#ensureState();

                if (action.revision !== stored.revision)
                    return yield* new ContentWriterRefusal({ kind: "conflict" });
                const current = yield* decodeContentDocument(stored.document);

                if (!equivalentNotes(action.content.notes, current.notes)) {
                    // The notes list belongs to the moderation flow alone; a CMS edit
                    // that would alter it is a caller bug, not a partial write.
                    return yield* new ContentWriterRefusal({ kind: "validation" });
                }

                const now = yield* Clock.currentTimeMillis;

                const document = yield* encodeContentDocument({
                    ...action.content,
                    updatedAt: nextUpdatedAt(Option.fromNullOr(current.updatedAt), now),
                });

                return yield* this.#commit(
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

        #approve(action: ApproveAction) {
            return Effect.gen({ self: this }, function* () {
                const stored = yield* this.#ensureState();

                const marker = yield* native("storage.get", () =>
                    this.writerState.storage.get<DecisionMarker>(markerKey("rejected", action.id)),
                );

                if (Option.isSome(marker)) {
                    // A rejected submission is final: answered without publishing,
                    // without mutating anything.
                    return yield* this.#respond("already-rejected", stored);
                }

                const deleted = yield* native("storage.get", () =>
                    this.writerState.storage.get<DecisionMarker>(markerKey("deleted", action.id)),
                );

                if (Option.isSome(deleted)) {
                    // A deleted note is final: a stale or retried approval of its id
                    // must never append it back to the document.
                    return yield* this.#respond("not-found", stored);
                }

                const content = yield* decodeContentDocument(stored.document);
                const existing = content.notes.find((note) => note.id === action.id);

                if (existing !== undefined) {
                    if (!sameNoteContent(existing, action))
                        return yield* new ContentWriterRefusal({ kind: "validation" });

                    // Publication state is only claimed once the mirror is confirmed:
                    // a failed or uncertain projection keeps the decision pending.
                    if (stored.dirty) {
                        yield* this.#pump();
                        const after = yield* this.#readStored();

                        if (Option.isNone(after) || after.value.dirty) {
                            return yield* new ContentWriterRefusal({ kind: "unavailable" });
                        }
                    }

                    const latest = yield* this.#readStored();

                    return yield* this.#respond(
                        "already-approved",
                        Option.getOrElse(latest, () => stored),
                    );
                }

                if (content.notes.length >= MAX_NOTES) {
                    // Capacity is reported, never silently evicted: the submission
                    // stays pending in the Discord inbox.
                    return yield* new ContentWriterRefusal({ kind: "capacity" });
                }

                const now = yield* Clock.currentTimeMillis;

                const document = yield* encodeContentDocument({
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

                return yield* this.#commit(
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

        #deleteNote(action: DeleteNoteAction) {
            return Effect.gen({ self: this }, function* () {
                const stored = yield* this.#ensureState();
                const content = yield* decodeContentDocument(stored.document);

                if (!content.notes.some((note) => note.id === action.id)) {
                    // A prior deletion may still be visible in the unconfirmed mirror.
                    if (stored.dirty)
                        return yield* new ContentWriterRefusal({ kind: "unavailable" });

                    return yield* this.#respond("not-found", stored);
                }

                const now = yield* Clock.currentTimeMillis;

                const document = yield* encodeContentDocument({
                    ...content,
                    notes: content.notes.filter((note) => note.id !== action.id),
                    updatedAt: nextUpdatedAt(Option.fromNullOr(content.updatedAt), now),
                });

                const result = yield* this.#commit(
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

        #reject(action: { action: "reject"; id: string }) {
            return Effect.gen({ self: this }, function* () {
                const stored = yield* this.#ensureState();

                const marker = yield* native("storage.get", () =>
                    this.writerState.storage.get<DecisionMarker>(markerKey("rejected", action.id)),
                );

                if (Option.isSome(marker)) {
                    return yield* this.#respond("already-rejected", stored);
                }

                const content = yield* decodeContentDocument(stored.document);

                if (content.notes.some((note) => note.id === action.id)) {
                    // Authoritative content wins over any stale interaction: the
                    // review message may have been updated already. Refused as a
                    // success outcome, never retroactively applied.
                    if (stored.dirty)
                        return yield* new ContentWriterRefusal({ kind: "unavailable" });

                    return yield* this.#respond("already-approved", stored);
                }

                const rejection: ContentDecision = { id: action.id, decision: "rejected" };

                // Persist only the decision — never the visitor text.
                yield* this.#journal.write(
                    (storage) =>
                        transactional(() =>
                            storage.put(markerKey("rejected", action.id), {
                                id: action.id,
                                decision: "rejected",
                            } satisfies DecisionMarker),
                        ),
                    Option.some(rejection),
                );

                return yield* this.#respond("rejected", stored);
            });
        }

        /**
         * Persist the authoritative state first, then run the projection pump.
         * The mutation is durable either way; only a confirmed mirror lets the
         * success outcome be claimed, otherwise the caller sees 503.
         */
        #commit(
            next: StoredState,
            outcome: "updated" | "approved" | "deleted",
            deletion = Option.none<{ readonly id: string }>(),
        ) {
            return Effect.gen({ self: this }, function* () {
                // Arm recovery before committing authority: termination between the
                // durable write and the projection must not strand an approved note.
                const due = (yield* Clock.currentTimeMillis) + PROJECTION_RETRY_MS;

                const alarm = yield* native("storage.getAlarm", () =>
                    this.writerState.storage.getAlarm(),
                );

                if (Option.isNone(alarm) || alarm.value > due) {
                    yield* native("storage.setAlarm", () => this.writerState.storage.setAlarm(due));
                }

                yield* this.#journal.write(
                    (storage) =>
                        Effect.gen(function* () {
                            yield* transactional(() => storage.put(STATE_KEY, next));

                            if (Option.isSome(deletion)) {
                                yield* transactional(() =>
                                    storage.put(markerKey("deleted", deletion.value.id), {
                                        id: deletion.value.id,
                                        decision: "deleted",
                                    } satisfies DecisionMarker),
                                );
                            }
                        }),
                    Option.map(deletion, ({ id }): ContentDecision => ({
                        id,
                        decision: "deleted",
                    })),
                );
                yield* this.#pump();
                const stored = yield* this.#readStored();

                if (Option.isNone(stored) || stored.value.dirty)
                    return yield* new ContentWriterRefusal({ kind: "unavailable" });

                return yield* this.#respond(outcome, stored.value);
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
        #pump() {
            return Effect.gen({ self: this }, function* () {
                if (!(yield* this.#journal.isLegacy)) return;

                if (Option.isSome(this.#inFlightWrite)) {
                    const previous = yield* Effect.result(
                        settleWithin(this.#inFlightWrite.value).pipe(
                            // A rejected earlier write has settled: a new attempt may start.
                            Effect.catchTag("ContentWriterStorageFailure", (failure) =>
                                Effect.logWarning("ContentWriter earlier projection", failure._tag),
                            ),
                        ),
                    );

                    if (Result.isFailure(previous)) {
                        yield* Effect.logWarning("ContentWriter projection", previous.failure._tag);
                        const retryAt = (yield* Clock.currentTimeMillis) + PROJECTION_RETRY_MS;
                        yield* native("storage.setAlarm", () =>
                            this.writerState.storage.setAlarm(retryAt),
                        );

                        return;
                    }
                }

                this.#inFlightWrite = Option.none();
                const stored = yield* this.#readStored();

                if (Option.isNone(stored) || !stored.value.dirty) return;
                const owed = stored.value;
                const projected = yield* Effect.result(this.#attemptProjection(owed.document));

                if (Result.isSuccess(projected)) {
                    yield* this.#persist({
                        revision: owed.revision,
                        publishedRevision: owed.revision,
                        document: owed.document,
                        dirty: false,
                    });
                    this.#inFlightWrite = Option.none();

                    return;
                }

                yield* Effect.logWarning("ContentWriter projection", projected.failure._tag);

                // An unsettled write may still land, so it waits longer than a rejected one.
                const retryAt =
                    (yield* Clock.currentTimeMillis) +
                    (Predicate.isTagged(projected.failure, "ProjectionUnsettled")
                        ? PROJECTION_RETRY_MS * 4
                        : PROJECTION_RETRY_MS);

                yield* native("storage.setAlarm", () => this.writerState.storage.setAlarm(retryAt));
            });
        }

        /**
         * One bounded projection attempt. An unsettled native write stays referenced
         * in {@link inFlightWrite}; the next pump run waits for it to settle before
         * issuing anything else.
         */
        #attemptProjection(document: string) {
            const write = this.writerEnv.PRESENCE_KV.put(CONTENT_KEY, document);

            this.#inFlightWrite = Option.some(write);

            return settleWithin(write);
        }

        #readStored() {
            return Effect.gen({ self: this }, function* () {
                const stored = yield* native("storage.get", () =>
                    this.writerState.storage.get<StoredState>(STATE_KEY),
                );

                if (
                    Option.isSome(stored) &&
                    !Option.contains(this.#canonicalDocument, stored.value.document)
                ) {
                    // Decode legacy records before touching them so malformed
                    // authority data fails closed. Re-encode only the document; the
                    // revision, publication marker, dirty bit, and rejection markers
                    // remain unchanged.
                    const canonical = yield* encodeContentDocument(
                        yield* decodeContentDocument(stored.value.document),
                    );

                    if (canonical !== stored.value.document) {
                        const migrated = { ...stored.value, document: canonical };
                        yield* this.#persist(migrated);
                        this.#canonicalDocument = Option.some(canonical);

                        return Option.some(migrated);
                    }

                    this.#canonicalDocument = Option.some(canonical);
                }

                return stored;
            });
        }

        #ensureState() {
            return Effect.gen({ self: this }, function* () {
                const stored = yield* this.#readStored();

                if (Option.isSome(stored)) return stored.value;

                // Bootstrap: adopt whatever KV holds as revision 1 — that projection
                // is already published by definition. Runs under the lock, so no
                // mutation can interleave with the adopt.
                const existing = yield* native("kv.get", () =>
                    this.writerEnv.PRESENCE_KV.get(CONTENT_KEY),
                );

                // KV is also a legacy storage boundary. Validate and canonicalize it
                // before persisting the bootstrap record; a malformed value must not
                // be replaced by defaults.
                const content = Option.isNone(existing)
                    ? DEFAULT_SITE_CONTENT
                    : yield* decodeContentDocument(existing.value);

                const document = yield* encodeContentDocument(content);

                const fresh: StoredState = {
                    revision: 1,
                    publishedRevision: 1,
                    document,
                    dirty: false,
                };

                yield* this.#persist(fresh);

                return fresh;
            });
        }

        #persist(state: StoredState) {
            return this.#journal.write((storage) =>
                transactional(() => storage.put(STATE_KEY, state)),
            );
        }

        #toWriterState(stored: StoredState) {
            return decodeContentDocument(stored.document).pipe(
                Effect.map((content) => ({
                    revision: stored.revision,
                    content,
                    publishedRevision: stored.publishedRevision,
                })),
            );
        }

        #respond(outcome: ContentWriterResult["outcome"], stored: StoredState) {
            return this.#toWriterState(stored).pipe(Effect.map((state) => ({ outcome, state })));
        }
    };
