import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { PRESENCE_SNAPSHOT_KEY, PRESENCE_STALE_AFTER_MS } from "./config.ts";
import { ApiUnavailable } from "./api-errors.ts";
import { IsoTimestamp } from "@artisann-port/portfolio-domain/content";
import { historyField, nextPresenceHistory, withFreshness } from "./presence.ts";
import { PresenceSnapshot, UNINITIALIZED_SNAPSHOT } from "./schema.ts";
import type { DurableObjectStorageLike } from "./content-writer.ts";
import type { EffectRunner } from "./effect-runner.ts";
import type { PresenceKvBinding } from "./store.ts";

/**
 * The small subset of native Durable Object storage used by presence.
 *
 * Presence deliberately stores the JSON representation rather than an object:
 * this makes the value an explicit, schema-validated document and keeps it
 * compatible with the legacy KV representation during the one-time migration.
 */
export type PresenceStorage = Pick<DurableObjectStorageLike, "get" | "put" | "setAlarm">;

/** A hibernatable WebSocket attachment as seen by the controller. */
export interface PresenceSocket {
    send(message: string): void;
    close(code?: number, reason?: string): void;
}

/** The presence operation an `ApiUnavailable` failure names. */
type PresenceOperation =
    | "presence.get"
    | "presence.publish"
    | "presence.connect"
    | "presence.alarm";

const unavailable = (operation: PresenceOperation): ApiUnavailable =>
    new ApiUnavailable({ operation });

const SnapshotDocument = Schema.fromJsonString(PresenceSnapshot);

const decodeStoredSnapshot = Schema.decodeUnknownEffect(SnapshotDocument);

const encodeStoredSnapshot = Schema.encodeEffect(SnapshotDocument);

function freshProjection(snapshot: PresenceSnapshot, now: number): PresenceSnapshot {
    return withFreshness(snapshot, DateTime.toDateUtc(DateTime.makeUnsafe(now)));
}

/** What hosts the presence authority: its storage, the legacy KV value, peers, and clock. */
export interface PresenceHost {
    readonly presenceStorage: PresenceStorage;
    readonly legacyPresence: PresenceKvBinding;
    /** The attached sockets, discovered on every fanout. */
    readonly presencePeers: () => ReadonlyArray<PresenceSocket>;
    readonly runEffect: EffectRunner;
    readonly presenceClock: () => number;
}

/**
 * The key of the method that attaches an upgraded socket. A symbol key keeps it off the
 * Durable Object's RPC surface, which only names string-keyed prototype methods.
 */
export const attachPeer = Symbol("Presence.attachPeer");

/**
 * The authoritative presence Durable Object's behavior, added to a host class. Workerd
 * exposes RPC only through prototype methods of a `DurableObject` subclass, so the methods
 * live on the native class's own prototype chain; internals are `#private`, which RPC never
 * exposes. TypeScript requires a mixin base constructor to take `any[]`.
 *
 * Every operation, including native socket acceptance and initial send, runs
 * under `snapshotLock`, one semaphore permit. It is the snapshot's row lock:
 * each read of the stored snapshot and every write that depends on it happen
 * inside one permit, so no other operation can interleave between them. The
 * permit is released after both success and failure so a transient unavailable
 * storage operation cannot poison all future invocations. No fiber remains
 * between native workerd invocations.
 */
export const PresenceBehavior = <Base extends new (...args: any[]) => PresenceHost>(Base: Base) =>
    class extends Base {
        readonly #snapshotLock = Semaphore.makeUnsafe(1);

        #withSnapshotLock<A>(effect: Effect.Effect<A, ApiUnavailable>): Promise<A> {
            return this.runEffect(this.#snapshotLock.withPermits(1)(effect));
        }

        /**
         * Read the DO document, migrating the old KV value only when the DO has
         * never been initialized. A failed KV read does not write an initialization
         * marker, so a later invocation can retry the migration. Callers hold
         * `snapshotLock`, so the existence check and the initialization write
         * cannot interleave with another write.
         */
        #loadOrMigrateSnapshot(
            operation: PresenceOperation,
        ): Effect.Effect<PresenceSnapshot, ApiUnavailable> {
            return Effect.gen({ self: this }, function* () {
                const stored = yield* Effect.tryPromise({
                    try: () => this.presenceStorage.get<unknown>(PRESENCE_SNAPSHOT_KEY),
                    catch: () => unavailable(operation),
                });

                if (Option.isSome(stored)) {
                    return yield* decodeStoredSnapshot(stored.value).pipe(
                        Effect.mapError(() => unavailable(operation)),
                    );
                }

                const legacyValue = yield* Effect.tryPromise({
                    try: () => this.legacyPresence.get(PRESENCE_SNAPSHOT_KEY),
                    catch: () => unavailable(operation),
                });

                let initial = UNINITIALIZED_SNAPSHOT;

                if (Option.isSome(legacyValue)) {
                    // A corrupt legacy value is abandoned: the native object becomes the authority.
                    initial = yield* decodeStoredSnapshot(legacyValue.value).pipe(
                        Effect.tapError((error) =>
                            Effect.logWarning("Presence legacy snapshot discarded", error._tag),
                        ),
                        Effect.orElseSucceed(() => UNINITIALIZED_SNAPSHOT),
                    );
                }

                const encoded = yield* encodeStoredSnapshot(initial).pipe(
                    Effect.mapError(() => unavailable(operation)),
                );

                yield* Effect.tryPromise({
                    try: () => this.presenceStorage.put(PRESENCE_SNAPSHOT_KEY, encoded),
                    catch: () => unavailable(operation),
                });

                return initial;
            });
        }

        #broadcast(
            snapshot: PresenceSnapshot,
            operation: PresenceOperation,
        ): Effect.Effect<void, ApiUnavailable> {
            return Effect.gen({ self: this }, function* () {
                const message = yield* encodeStoredSnapshot(snapshot).pipe(
                    Effect.mapError(() => unavailable(operation)),
                );

                // This is intentionally discovered on every fanout. Native
                // hibernation can reconstruct a DO after the controller is gone.
                const sockets = yield* Effect.try({
                    try: () => this.presencePeers(),
                    catch: () => unavailable(operation),
                });

                yield* Effect.forEach(
                    sockets,
                    (socket) =>
                        Effect.try({
                            try: () => socket.send(message),
                            catch: () => unavailable(operation),
                        }).pipe(
                            // One broken attachment must not suppress the committed value for
                            // any other visitor. Native close/error cleanup owns its removal.
                            Effect.catch((error) =>
                                Effect.logWarning(
                                    "Presence broadcast skipped a socket",
                                    error.operation,
                                ),
                            ),
                        ),
                    { discard: true },
                );
            });
        }

        getSnapshot(): Promise<PresenceSnapshot> {
            return this.#withSnapshotLock(
                Effect.gen({ self: this }, function* () {
                    const snapshot = yield* this.#loadOrMigrateSnapshot("presence.get");

                    return freshProjection(snapshot, this.presenceClock());
                }).pipe(Effect.withSpan("Presence.getSnapshot")),
            );
        }

        publishSnapshot(snapshot: PresenceSnapshot): Promise<PresenceSnapshot> {
            return this.#withSnapshotLock(
                Effect.gen({ self: this }, function* () {
                    const validated = yield* Schema.decodeEffect(PresenceSnapshot)(snapshot).pipe(
                        Effect.mapError(() => unavailable("presence.publish")),
                    );

                    // PresenceSnapshot intentionally accepts a non-empty string for
                    // stored data; publication is stricter and requires canonical ISO.
                    const observationTime = yield* Schema.decodeUnknownEffect(IsoTimestamp)(
                        validated.updatedAt,
                    ).pipe(Effect.mapError(() => unavailable("presence.publish")));

                    const current = yield* this.#loadOrMigrateSnapshot("presence.publish");
                    const observedAt = Date.parse(observationTime);
                    const now = this.presenceClock();

                    if (!Number.isFinite(now) || !Number.isFinite(observedAt)) {
                        return yield* unavailable("presence.publish");
                    }

                    // History is owned here: whatever the publisher sent is replaced
                    // by the stored history plus the stored song when the track changed.
                    const { history: _published, ...observation } = validated;

                    const canonical = {
                        ...observation,
                        // `stale` is a reader projection, never an observation fact.
                        stale: false,
                        updatedAt:
                            observedAt > now
                                ? DateTime.formatIso(DateTime.makeUnsafe(now))
                                : observationTime,
                        ...historyField(
                            nextPresenceHistory(
                                Option.some(current),
                                Option.fromNullOr(observation.song),
                            ),
                        ),
                    } satisfies PresenceSnapshot;

                    const currentAt =
                        current.updatedAt === null ? null : Date.parse(current.updatedAt);

                    const canonicalAt = Date.parse(canonical.updatedAt);

                    // Retries of an older observation must not renew liveness or overwrite
                    // a newer song. Equal timestamps are intentionally accepted.
                    if (
                        currentAt !== null &&
                        Number.isFinite(currentAt) &&
                        canonicalAt < currentAt
                    ) {
                        return freshProjection(current, now);
                    }

                    const encoded = yield* encodeStoredSnapshot(canonical).pipe(
                        Effect.mapError(() => unavailable("presence.publish")),
                    );

                    yield* Effect.tryPromise({
                        try: () => this.presenceStorage.put(PRESENCE_SNAPSHOT_KEY, encoded),
                        catch: () => unavailable("presence.publish"),
                    });
                    yield* Effect.tryPromise({
                        try: () =>
                            this.presenceStorage.setAlarm(
                                canonicalAt + PRESENCE_STALE_AFTER_MS + 1,
                            ),
                        catch: () => unavailable("presence.alarm"),
                    });
                    yield* this.#broadcast(freshProjection(canonical, now), "presence.publish");

                    return canonical;
                }).pipe(Effect.withSpan("Presence.publishSnapshot")),
            );
        }

        [attachPeer](socket: PresenceSocket, accept: () => void): Promise<void> {
            return this.#withSnapshotLock(
                Effect.gen({ self: this }, function* () {
                    const snapshot = yield* this.#loadOrMigrateSnapshot("presence.connect");
                    const projection = freshProjection(snapshot, this.presenceClock());

                    if (!projection.stale && projection.updatedAt !== null) {
                        const updatedAt = projection.updatedAt;
                        // A migrated legacy observation may not have a native alarm yet.
                        yield* Effect.tryPromise({
                            try: () =>
                                this.presenceStorage.setAlarm(
                                    Date.parse(updatedAt) + PRESENCE_STALE_AFTER_MS + 1,
                                ),
                            catch: () => unavailable("presence.connect"),
                        });
                    }

                    const message = yield* encodeStoredSnapshot(projection).pipe(
                        Effect.mapError(() => unavailable("presence.connect")),
                    );

                    // Native accept registers the attachment with hibernation. It must
                    // happen inside the same permit as the first read/send, after the
                    // authority has been read so a failed initialization leaves no
                    // accepted socket behind.
                    yield* Effect.try({
                        try: () => {
                            accept();
                            socket.send(message);
                        },
                        catch: () => unavailable("presence.connect"),
                    });
                }).pipe(Effect.withSpan("Presence.connect")),
            );
        }

        alarm(): Promise<void> {
            return this.#withSnapshotLock(
                Effect.gen({ self: this }, function* () {
                    const current = yield* this.#loadOrMigrateSnapshot("presence.alarm");
                    const now = this.presenceClock();

                    if (!Number.isFinite(now)) return yield* unavailable("presence.alarm");

                    const projection = freshProjection(current, now);

                    if (!projection.stale && projection.updatedAt !== null) {
                        const deadline =
                            Date.parse(projection.updatedAt) + PRESENCE_STALE_AFTER_MS + 1;

                        if (!Number.isFinite(deadline)) return yield* unavailable("presence.alarm");
                        yield* Effect.tryPromise({
                            try: () => this.presenceStorage.setAlarm(deadline),
                            catch: () => unavailable("presence.alarm"),
                        });

                        return;
                    }

                    // Alarm work reads the current authority and broadcasts its stale
                    // projection. There is no in-memory timer or long-lived fiber.
                    yield* this.#broadcast(projection, "presence.alarm");
                }).pipe(Effect.withSpan("Presence.alarm")),
            );
        }
    };
