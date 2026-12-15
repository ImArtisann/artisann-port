/**
 * The presence worker: the only writer of the presence snapshot after the
 * cutover.
 *
 * Every state transition runs through one ordered reducer. Gateway dispatches
 * arrive on a single `gateway.dispatch` stream consumed sequentially, and the
 * periodic confirmation request takes the same mutex, so no two fibers can
 * interleave a merge, a pending-nonce change, or a publish decision.
 *
 * Only confirmed data renews the snapshot: a live PRESENCE_UPDATE for the
 * configured user in the configured guild, or a nonce-matched single-chunk
 * GUILD_MEMBERS_CHUNK. `not_found`, an absent member, an unavailable guild, a
 * timed-out request, and a rejected send are all **unknown** — they renew
 * nothing and let the reader's freshness window expire the old observation
 * rather than fabricating an offline status.
 */
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
    DiscordPresence,
    type DiscordPresence as DiscordPresenceValue,
} from "@artisann-port/presence/activity";
import { mergePresence } from "@artisann-port/presence/presence";
import type { PresenceSnapshot } from "@artisann-port/presence/schema";
import { DiscordGateway } from "dfx/DiscordGateway";
import * as SendEvent from "dfx/DiscordGateway/Shard/sendEvents";
import type * as Discord from "dfx/types";
import { BotConfig } from "./config.ts";
import { GuildId, UserId } from "./discord-schema.ts";
import { BotPresenceClient, type BotPresenceClientService } from "./presence-client.ts";
import { BotStorageError } from "./portfolio-client.ts";
import { superviseForever } from "./supervise.ts";

/** One GUILD_MEMBERS_CHUNK dispatch, narrowed before it reaches the reducer. */
export interface MemberChunkEvent {
    readonly guildId: GuildId;
    readonly nonce: Option.Option<string>;
    readonly chunkIndex: number;
    readonly chunkCount: number;
    /** User ids of the returned members. */
    readonly memberIds: ReadonlyArray<UserId>;
    /** `true` when Discord answered `not_found` for the requested id. */
    readonly notFound: boolean;
    /**
     * Owner of {@link presence}, captured from the raw payload before decoding:
     * `DiscordPresence` carries no user id, so the reducer cannot match it later.
     */
    readonly presenceUserId: Option.Option<UserId>;
    /**
     * `true` when Discord sent presence data that yields no usable presence for
     * the requested member — undecodable, or owned by another member. The
     * reducer treats this as unknown, never as a confirmed offline status.
     */
    readonly presenceUnknown: boolean;
    /** Raw presence object for the targeted member, when one was returned. */
    readonly presence: Option.Option<DiscordPresenceValue>;
}

/** Everything the ordered reducer accepts, transport-independent. */
export type PresenceEvent =
    /** READY or RESUMED: old nonces are void and confirmation reopens. */
    | { readonly kind: "session-open" }
    /** The target guild became available. */
    | { readonly kind: "guild-available"; readonly guildId: GuildId }
    /** The target guild went away: pending request void, polling paused. */
    | { readonly kind: "guild-unavailable"; readonly guildId: GuildId }
    | {
          readonly kind: "presence";
          readonly guildId: GuildId;
          readonly userId: UserId;
          readonly payload: DiscordPresenceValue;
      }
    | { readonly kind: "chunk"; readonly chunk: MemberChunkEvent };

/** Worker construction dependencies; the typed presence client is injected. */
export interface PresenceWorkerOptions {
    readonly client: BotPresenceClientService;
    readonly serverId: GuildId;
    readonly userId: UserId;
}

/**
 * The targeted member confirmation: paused after a target GUILD_DELETE until
 * the guild returns, otherwise idle or awaiting the reply to one request nonce.
 */
type Confirmation = Data.TaggedEnum<{
    Paused: {};
    Idle: {};
    Awaiting: { readonly nonce: string };
}>;

const Confirmation = Data.taggedEnum<Confirmation>();

interface WorkerState {
    readonly snapshot: Option.Option<PresenceSnapshot>;
    /** Bumped for every accepted observation. */
    readonly version: number;
    /** The version whose document storage actually accepted; behind `version` while dirty. */
    readonly publishedVersion: number;
    readonly confirmation: Confirmation;
}

const INITIAL_STATE: WorkerState = {
    snapshot: Option.none(),
    version: 0,
    publishedVersion: 0,
    confirmation: Confirmation.Idle(),
};

/** A silent request must never renew anything; it expires unknown. */
const REQUEST_TIMEOUT = "15 seconds";

/** The dirty-flush cadence: one write of the latest merged snapshot. */
const FLUSH_INTERVAL = "2 seconds";

/** The targeted confirmation cadence. */
const CONFIRM_INTERVAL = "60 seconds";

/** A returned member with no presence at all confirms a real offline status. */
const OFFLINE_PRESENCE: DiscordPresence = { status: "offline", activities: [] };

export interface PresenceWorker {
    /** Seed the reducer from persisted state; a failed read must fail startup. */
    readonly bootstrap: Effect.Effect<void, BotStorageError>;
    /** Apply one event through the ordered reducer. */
    readonly handle: (event: PresenceEvent) => Effect.Effect<void>;
    /**
     * Arm a targeted member request, returning its nonce. `Option.none()` means
     * the target guild is unavailable and polling stays paused.
     */
    readonly requestSnapshot: Effect.Effect<Option.Option<string>, never, Scope.Scope>;
    /** The current reducer state, dirty or not. */
    readonly snapshot: Effect.Effect<Option.Option<PresenceSnapshot>>;
    /** Write the dirty snapshot when one is waiting; failures keep it dirty. */
    readonly flush: Effect.Effect<void>;
}

/**
 * What one answered member request proves about the target. Only `Offline`
 * and `Observed` are confirmations; every other case is unknown and renews
 * nothing, so the reader's freshness window expires the old observation.
 */
type ChunkEvidence = Data.TaggedEnum<{
    /** Discord answered `not_found`: membership is unknown. */
    NotFound: {};
    MemberAbsent: {};
    /** Presence data that failed to decode or cannot be attributed. */
    PresenceUnusable: {};
    /** The member was returned with no presence at all. */
    Offline: {};
    OtherUser: {};
    Observed: { readonly presence: DiscordPresenceValue };
}>;

const ChunkEvidence = Data.taggedEnum<ChunkEvidence>();

const chunkEvidence = (chunk: MemberChunkEvent, userId: UserId): ChunkEvidence => {
    if (chunk.notFound) return ChunkEvidence.NotFound();

    if (!chunk.memberIds.includes(userId)) return ChunkEvidence.MemberAbsent();

    if (chunk.presenceUnknown) return ChunkEvidence.PresenceUnusable();

    if (Option.isNone(chunk.presence)) return ChunkEvidence.Offline();

    if (!Option.contains(chunk.presenceUserId, userId)) return ChunkEvidence.OtherUser();

    return ChunkEvidence.Observed({ presence: chunk.presence.value });
};

export const makePresenceWorker = Effect.fn("Presence.makeWorker")(function* (
    options: PresenceWorkerOptions,
) {
    const cryptography = yield* SecureRandom.SecureRandom;
    const state = yield* Ref.make<WorkerState>(INITIAL_STATE);
    // One mutex for every state transition: dispatch reducer, timer-armed
    // requests, and flush publish decisions.
    const mutex = yield* Semaphore.make(1);
    const flushMutex = yield* Semaphore.make(1);

    const acceptObservation = (presence: DiscordPresence) =>
        Effect.gen(function* () {
            const observedAt = yield* DateTime.nowAsDate;
            yield* Ref.update(state, (current) => ({
                ...current,
                snapshot: Option.some(mergePresence(current.snapshot, presence, observedAt)),
                version: current.version + 1,
                // Any accepted observation retires the outstanding request, so a
                // late reply cannot overwrite newer truth.
                confirmation: Confirmation.$is("Awaiting")(current.confirmation)
                    ? Confirmation.Idle()
                    : current.confirmation,
            }));
        });

    const reduceChunk = (chunk: MemberChunkEvent) =>
        Effect.gen(function* () {
            if (chunk.guildId !== options.serverId) return;
            const current = yield* Ref.get(state);

            if (
                Option.isNone(chunk.nonce) ||
                !Confirmation.$is("Awaiting")(current.confirmation) ||
                current.confirmation.nonce !== chunk.nonce.value
            )
                return;

            if (chunk.chunkIndex !== 0 || chunk.chunkCount !== 1) {
                yield* Effect.logError(
                    "Presence: rejecting an unexpected multi-chunk member response",
                );

                return;
            }

            yield* Ref.update(state, (pending) => ({
                ...pending,
                confirmation: Confirmation.Idle(),
            }));

            yield* ChunkEvidence.$match(chunkEvidence(chunk, options.userId), {
                NotFound: () =>
                    Effect.logDebug("Presence: targeted member request returned not_found"),
                MemberAbsent: () => Effect.void,
                PresenceUnusable: () =>
                    Effect.logError(
                        "Presence: member chunk carried no usable presence for the target",
                    ),
                Offline: () => acceptObservation(OFFLINE_PRESENCE),
                OtherUser: () =>
                    Effect.logError("Presence: member chunk carried a presence for another user"),
                Observed: ({ presence }) => acceptObservation(presence),
            });
        });

    const reduce = (event: PresenceEvent) =>
        Effect.gen(function* () {
            switch (event.kind) {
                case "session-open":
                case "guild-available": {
                    if (event.kind === "guild-available" && event.guildId !== options.serverId)
                        return;

                    // The target guild is reachable: void the outstanding request and confirm again.
                    yield* Ref.update(state, (current) => ({
                        ...current,
                        confirmation: Confirmation.Idle(),
                    }));

                    return;
                }

                case "guild-unavailable": {
                    if (event.guildId !== options.serverId) return;

                    // The guild's presence is unknown, not offline, until it returns.
                    yield* Ref.update(state, (current) => ({
                        ...current,
                        confirmation: Confirmation.Paused(),
                    }));

                    return;
                }

                case "presence": {
                    if (event.guildId === options.serverId && event.userId === options.userId)
                        yield* acceptObservation(event.payload);

                    return;
                }

                case "chunk": {
                    yield* reduceChunk(event.chunk);

                    return;
                }
            }
        });

    const flush = flushMutex.withPermits(1)(
        Effect.gen(function* () {
            const before = yield* mutex.withPermits(1)(Ref.get(state));

            if (before.version === before.publishedVersion || Option.isNone(before.snapshot))
                return;
            const captured = before.snapshot.value;
            const capturedVersion = before.version;
            const result = yield* Effect.exit(options.client.savePresence(captured));

            if (Exit.isFailure(result)) {
                yield* Effect.logWarning(
                    "Presence: storage rejected the snapshot write; it stays dirty",
                    result.cause,
                );

                return;
            }

            yield* mutex.withPermits(1)(
                Ref.update(state, (current) =>
                    current.version === capturedVersion
                        ? { ...current, publishedVersion: capturedVersion }
                        : current,
                ),
            );
        }),
    );

    const requestSnapshot = Effect.gen(function* () {
        const armed = yield* mutex.withPermits(1)(
            Effect.gen(function* () {
                const current = yield* Ref.get(state);

                if (Confirmation.$is("Paused")(current.confirmation)) return Option.none<string>();
                const nonce = (yield* cryptography.uuidV4()).replaceAll("-", "");
                yield* Ref.set(state, {
                    ...current,
                    confirmation: Confirmation.Awaiting({ nonce }),
                });

                return Option.some(nonce);
            }),
        );

        if (Option.isNone(armed)) return armed;
        const nonce = armed.value;
        // A silent request expires unknown; it never changes updatedAt.
        yield* Effect.forkScoped(
            Effect.gen(function* () {
                yield* Effect.sleep(REQUEST_TIMEOUT);
                yield* mutex.withPermits(1)(
                    Ref.update(state, (current) =>
                        Confirmation.$is("Awaiting")(current.confirmation) &&
                        current.confirmation.nonce === nonce
                            ? { ...current, confirmation: Confirmation.Idle() }
                            : current,
                    ),
                );
            }),
        );

        return armed;
    });

    return {
        bootstrap: Effect.gen(function* () {
            const persisted = yield* options.client.loadPresence;
            yield* Ref.set(state, { ...INITIAL_STATE, snapshot: Option.some(persisted) });
        }),
        handle: (event) => mutex.withPermits(1)(reduce(event)),
        requestSnapshot,
        snapshot: Effect.map(Ref.get(state), (current) => current.snapshot),
        flush,
    } satisfies PresenceWorker;
}, Effect.provide(SecureRandom.layerWebCrypto));

const decodeGuildId = Schema.decodeUnknownOption(GuildId);

const decodeUserId = Schema.decodeUnknownOption(UserId);

/**
 * Narrow a GUILD_MEMBERS_CHUNK dispatch to the requested member's presence
 * evidence. A chunk for a guild id that is not a snowflake cannot be the
 * configured guild, so it is ignored.
 */
const toMemberChunkEvent = (
    data: Discord.GatewayGuildMembersChunkDispatchData,
): Option.Option<MemberChunkEvent> => {
    const memberIds = data.members.flatMap((member) =>
        Option.toArray(decodeUserId(member.user?.id)),
    );

    const rawPresences = data.presences ?? [];

    // Select the returned member's own presence: a chunk can carry
    // several, and index 0 is not necessarily the requested member.
    const rawPresence = rawPresences.find((presence) =>
        Option.exists(decodeUserId(presence.user?.id), (userId) => memberIds.includes(userId)),
    );

    const presence = Option.flatMap(
        Option.fromNullishOr(rawPresence),
        Schema.decodeUnknownOption(DiscordPresence),
    );

    return Option.map(decodeGuildId(data.guild_id), (guildId) => ({
        guildId,
        nonce: Option.fromNullishOr(data.nonce),
        chunkIndex: data.chunk_index,
        chunkCount: data.chunk_count,
        memberIds,
        notFound: (data.not_found?.length ?? 0) > 0,
        // Presence data Discord sent but that does not describe the
        // target: either it failed to decode, or it belongs to
        // someone else.
        presenceUnknown:
            rawPresence === undefined ? rawPresences.length > 0 : Option.isNone(presence),
        presenceUserId: decodeUserId(rawPresence?.user?.id),
        presence,
    }));
};

/**
 * Map one raw Gateway dispatch onto a reducer event, or ignore it. Ids that
 * are not snowflakes cannot match the configured guild or user, so their
 * dispatches are ignored too.
 */
const toPresenceEvent = (payload: Discord.GatewayReceivePayload): Option.Option<PresenceEvent> => {
    if (!("t" in payload) || payload.t === null || payload.t === undefined) return Option.none();

    switch (payload.t) {
        case "READY":
        case "RESUMED":
            return Option.some({ kind: "session-open" });
        case "GUILD_CREATE": {
            const guild = payload.d;
            const unavailable = "unavailable" in guild ? guild.unavailable === true : false;

            return Option.map(decodeGuildId(guild.id), (guildId): PresenceEvent =>
                unavailable
                    ? { kind: "guild-unavailable", guildId }
                    : { kind: "guild-available", guildId },
            );
        }

        case "GUILD_DELETE":
            return Option.map(decodeGuildId(payload.d.id), (guildId): PresenceEvent => ({
                kind: "guild-unavailable",
                guildId,
            }));
        case "PRESENCE_UPDATE":
            return Option.map(
                Option.all({
                    guildId: decodeGuildId(payload.d.guild_id),
                    userId: decodeUserId(payload.d.user.id),
                    payload: Schema.decodeUnknownOption(DiscordPresence)(payload.d),
                }),
                (event): PresenceEvent => ({ kind: "presence", ...event }),
            );
        case "GUILD_MEMBERS_CHUNK":
            return Option.map(toMemberChunkEvent(payload.d), (chunk): PresenceEvent => ({
                kind: "chunk",
                chunk,
            }));

        default:
            return Option.none();
    }
};

/**
 * Run the worker against the real Gateway: bootstrap first (a failed read
 * fails layer acquisition and therefore startup), then consume one ordered
 * dispatch stream, flush dirty snapshots every two seconds, and re-confirm the
 * target member every sixty seconds.
 *
 * None of the three loops can fail: each pass handles its own storage and
 * Gateway failures, so `Effect.repeat` only repeats successful passes and
 * nothing is retried. Each loop still runs under `superviseForever`, which
 * logs the cause of a defect instead of letting the loop die unobserved.
 */
export const PresenceWorkerLive: Layer.Layer<
    never,
    BotStorageError,
    DiscordGateway | BotPresenceClient | BotConfig
> = Layer.effectDiscard(
    Effect.gen(function* () {
        const gateway = yield* DiscordGateway;
        const client = yield* BotPresenceClient;
        const config = yield* BotConfig;

        const worker = yield* makePresenceWorker({
            client,
            serverId: config.serverId,
            userId: config.userId,
        });

        // Bootstrap before any subscription so an event cannot land first.
        yield* worker.bootstrap;

        const requestAndSend = Effect.gen(function* () {
            const armed = yield* worker.requestSnapshot;

            if (Option.isNone(armed)) return;

            const accepted = yield* gateway.send(
                SendEvent.requestGuildMembers({
                    guild_id: config.serverId,
                    user_ids: [config.userId],
                    presences: true,
                    nonce: armed.value,
                }),
            );

            if (!accepted) {
                // Queue rejection is not a confirmation and not an outage
                // verdict: the pending request simply expires unknown.
                yield* Effect.logWarning("Presence: the shard did not accept the member request");
            }
        });

        const reducerLoop = gateway.dispatch.pipe(
            Stream.runForEach((payload) => {
                const decoded = toPresenceEvent(payload);

                if (Option.isNone(decoded)) return Effect.void;
                const event = decoded.value;

                return Effect.flatMap(worker.handle(event), () =>
                    event.kind === "session-open" || event.kind === "guild-available"
                        ? requestAndSend
                        : Effect.void,
                );
            }),
        );

        const superviseLoop = <A, R>(label: string, loop: Effect.Effect<A, never, R>) =>
            Effect.forkScoped(
                superviseForever(loop, (cause) =>
                    Effect.logError(`Presence: ${label} failed`, cause),
                ),
            );

        yield* superviseLoop("dispatch reducer", reducerLoop);
        yield* superviseLoop(
            "flush loop",
            worker.flush.pipe(Effect.repeat(Schedule.spaced(FLUSH_INTERVAL))),
        );
        yield* superviseLoop(
            "confirmation loop",
            requestAndSend.pipe(Effect.repeat(Schedule.spaced(CONFIRM_INTERVAL))),
        );
    }),
);
