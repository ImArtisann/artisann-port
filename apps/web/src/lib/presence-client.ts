import { decodePresenceDocument, PresenceSnapshot } from "@artisann-port/presence/schema";
import type { NonEmptyReadonlyArray } from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";

/**
 * The presence: no snapshot answered yet; the latest snapshot arrived live and is current; it
 * arrived live but its source marks it stale; or the socket failed, keeping the last one known.
 */
export const PresenceState = Schema.TaggedUnion({
    Connecting: {},
    Live: { snapshot: PresenceSnapshot },
    Stale: { snapshot: PresenceSnapshot },
    Failed: { lastKnown: Schema.OptionFromNullOr(PresenceSnapshot) },
});

export type PresenceState = typeof PresenceState.Type;

export const INITIAL_PRESENCE: PresenceState = PresenceState.cases.Connecting.make({});

/** The last snapshot the presence holds, whether or not it is still current. */
export const lastKnownSnapshot = PresenceState.match({
    Connecting: () => Option.none<PresenceSnapshot>(),
    Live: ({ snapshot }) => Option.some(snapshot),
    Stale: ({ snapshot }) => Option.some(snapshot),
    Failed: ({ lastKnown }) => lastKnown,
});

const MAX_RECONNECT_DELAY = Duration.seconds(30);

// The exponent stops at 5 because 2^5 seconds already exceeds the cap.
const reconnectDelay = (attempt: number) =>
    Duration.min(
        Duration.times(Duration.seconds(1), 2 ** Math.min(attempt, 5)),
        MAX_RECONNECT_DELAY,
    );

/**
 * Presence must reconnect for the page's lifetime; per AGENTS.md "retry on a bounded cadence",
 * the 30-second cap is the cadence.
 */
const reconnectForever = (
    connect: (
        attempts: Ref.Ref<number>,
    ) => Effect.Effect<void, Socket.SocketError | Schema.SchemaError>,
): Effect.Effect<never> =>
    Effect.gen(function* () {
        const attempts = yield* Ref.make(0);

        while (true) {
            yield* connect(attempts).pipe(
                // The tag tells a socket failure from a malformed snapshot, without the frame.
                Effect.catch((error) =>
                    Effect.logWarning("presence: connection failed; reconnecting", {
                        error: error._tag,
                    }),
                ),
            );

            const attempt = yield* Ref.getAndUpdate(attempts, (current) => current + 1);

            yield* Effect.sleep(reconnectDelay(attempt));
        }
    });

/**
 * The last snapshot of a frame batch. A frame that fails to decode fails the batch, but first
 * hands the last valid snapshot to `keep`, so the page still shows it.
 */
const decodeBatch = (
    [first, ...rest]: NonEmptyReadonlyArray<string | Uint8Array>,
    keep: (snapshot: PresenceSnapshot) => Effect.Effect<boolean>,
) =>
    Effect.flatMap(decodePresenceDocument(first), (decoded) =>
        Effect.reduce(
            rest,
            () => decoded,
            (previous, frame) =>
                decodePresenceDocument(frame).pipe(Effect.tapError(() => keep(previous))),
        ),
    );

/** Failure changes availability without discarding the last valid song or snapshot. */
export const presenceStream = (endpoint: string): Stream.Stream<PresenceState> =>
    Stream.callback<PresenceState>(
        (states) => {
            let snapshot = Option.none<PresenceSnapshot>();

            const connection = Stream.callback<
                PresenceSnapshot,
                Socket.SocketError | Schema.SchemaError
            >(
                (snapshots) =>
                    Effect.gen(function* () {
                        const socket = yield* Socket.fromWebSocket(
                            Effect.acquireRelease(
                                Effect.try({
                                    try: () => new WebSocket(endpoint),
                                    catch: (cause) =>
                                        new Socket.SocketError({
                                            reason: new Socket.SocketOpenError({
                                                kind: "Unknown",
                                                cause,
                                            }),
                                        }),
                                }),
                                (ws) =>
                                    Effect.try(() => ws.close(1000)).pipe(
                                        Effect.catch(() =>
                                            Effect.logWarning("presence: WebSocket close failed"),
                                        ),
                                    ),
                            ),
                            { openTimeout: Duration.infinity },
                        );

                        const { pull } = yield* socket.reader;

                        while (true) {
                            const latest = yield* decodeBatch(yield* pull, (previous) =>
                                Queue.offer(snapshots, previous),
                            );

                            yield* Queue.offer(snapshots, latest);
                        }
                    }).pipe(Queue.into(snapshots)),
                { bufferSize: 1, strategy: "sliding" },
            ).pipe(
                Stream.tap((value) =>
                    Effect.sync(() => {
                        snapshot = Option.some(value);
                    }),
                ),
                Stream.tapError(() =>
                    Queue.offer(states, PresenceState.cases.Failed.make({ lastKnown: snapshot })),
                ),
            );

            return reconnectForever((attempts) =>
                connection.pipe(
                    Stream.runForEach((value) =>
                        Ref.set(attempts, 0).pipe(
                            Effect.andThen(
                                Queue.offer(
                                    states,
                                    value.stale
                                        ? PresenceState.cases.Stale.make({ snapshot: value })
                                        : PresenceState.cases.Live.make({ snapshot: value }),
                                ),
                            ),
                        ),
                    ),
                ),
            );
        },
        { bufferSize: 1, strategy: "sliding" },
    );
