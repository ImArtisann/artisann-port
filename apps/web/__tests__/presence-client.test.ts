import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scheduler from "effect/Scheduler";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import {
    INITIAL_PRESENCE,
    lastKnownSnapshot,
    PresenceState,
    presenceStream,
} from "../src/lib/presence-client.ts";
import type { PresenceSnapshot } from "@artisann-port/presence/schema";

const { Live, Failed } = PresenceState.cases;

const fibers: Fiber.Fiber<void>[] = [];

const sockets: LocalSocket[] = [];

const snapshot: PresenceSnapshot = {
    status: "online",
    song: {
        title: "Retained track",
        artist: "Fixture artist",
        url: "https://music.youtube.com/watch?v=fixture",
        artworkUrl: null,
    },
    playback: "playing",
    updatedAt: "2026-09-09T00:00:00.000Z",
    stale: false,
};

class LocalSocket extends EventTarget {
    static rejectConstruction = false;
    readyState = 0;
    binaryType = "blob";
    closed = false;
    rejectClose = false;
    constructor(readonly url: string) {
        super();

        if (LocalSocket.rejectConstruction) throw new Error("constructor unavailable");
        sockets.push(this);
    }
    open() {
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
    }
    close() {
        this.closed = true;
        this.readyState = 3;

        if (this.rejectClose) throw new Error("close unavailable");
        this.dispatchEvent(Object.assign(new Event("close"), { code: 1000, reason: "normal" }));
    }
    message(data: string | ArrayBuffer | Blob | number) {
        this.dispatchEvent(new MessageEvent("message", { data }));
    }
}

const latestSocket = () => {
    const socket = sockets.at(-1);

    if (socket === undefined) throw new Error("expected an active socket");

    return socket;
};

const connect = (endpoint: string) => {
    let state = INITIAL_PRESENCE;
    const states: PresenceState[] = [];

    const fiber = Effect.runFork(
        presenceStream(endpoint).pipe(
            Stream.runForEach((next) =>
                Effect.sync(() => {
                    state = next;
                    states.push(next);
                }),
            ),
        ),
        { scheduler: new Scheduler.MixedScheduler("sync") },
    );

    fibers.push(fiber);

    return { fiber, states, current: () => state };
};

beforeEach(() => {
    vi.useFakeTimers();
    LocalSocket.rejectConstruction = false;
    vi.stubGlobal("WebSocket", LocalSocket);
});

afterEach(async () => {
    for (const fiber of fibers.splice(0)) await Effect.runPromise(Fiber.interrupt(fiber));
    sockets.splice(0);
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

it("retains the last track through capped reconnects and resets backoff after valid data", async () => {
    const feed = connect("ws://shared/presence");
    await vi.advanceTimersByTimeAsync(0);
    latestSocket().open();
    latestSocket().message(JSON.stringify(snapshot));
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.current()).toEqual(Live.make({ snapshot }));

    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
        const count = sockets.length;
        latestSocket().open();
        latestSocket().dispatchEvent(new Event("error"));
        await vi.advanceTimersByTimeAsync(0);
        expect(feed.current()).toEqual(Failed.make({ lastKnown: Option.some(snapshot) }));
        expect(latestSocket().closed).toBe(true);
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(sockets).toHaveLength(count);
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets).toHaveLength(count + 1);
    }

    latestSocket().open();
    latestSocket().message(JSON.stringify(snapshot));
    await vi.advanceTimersByTimeAsync(0);
    latestSocket().message("not JSON");
    await vi.advanceTimersByTimeAsync(0);
    const count = sockets.length;
    expect(feed.current()).toEqual(Failed.make({ lastKnown: Option.some(snapshot) }));
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(count + 1);
    await Effect.runPromise(Fiber.interrupt(feed.fiber));
    expect(latestSocket().closed).toBe(true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(count + 1);
});

it.each([
    "not JSON",
    JSON.stringify({ status: "unexpected" }),
    new TextEncoder().encode(JSON.stringify(snapshot)).buffer,
    new Blob([JSON.stringify(snapshot)]),
    42,
])(
    "ends and retries the native connection after malformed or unsupported frame %s",
    async (frame) => {
        const feed = connect("ws://invalid/presence");
        await vi.advanceTimersByTimeAsync(0);
        latestSocket().open();
        latestSocket().message(frame);
        await vi.advanceTimersByTimeAsync(0);
        expect(feed.current()).toEqual(Failed.make({ lastKnown: Option.none() }));
        expect(latestSocket().closed).toBe(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(sockets).toHaveLength(2);
    },
);

it("recovers from constructor failure, preserves adjacent valid data, and rejects late frames", async () => {
    LocalSocket.rejectConstruction = true;
    const feed = connect("ws://recovery/presence");
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.current()).toEqual(Failed.make({ lastKnown: Option.none() }));
    LocalSocket.rejectConstruction = false;
    await vi.advanceTimersByTimeAsync(1000);
    latestSocket().open();
    latestSocket().message(JSON.stringify(snapshot));
    latestSocket().message("invalid");
    await vi.advanceTimersByTimeAsync(0);
    expect(feed.current()).toEqual(Failed.make({ lastKnown: Option.some(snapshot) }));
    const count = feed.states.length;
    const old = latestSocket();
    await Effect.runPromise(Fiber.interrupt(feed.fiber));
    old.open();
    old.message(JSON.stringify({ ...snapshot, status: "dnd" }));
    old.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(60000);
    expect(feed.states).toHaveLength(count);
});

it.each([false, true])(
    "keeps quiet connections open without a handshake or idle deadline (opened=%s)",
    async (opened) => {
        const feed = connect("ws://quiet/presence");
        await vi.advanceTimersByTimeAsync(0);

        if (opened) latestSocket().open();
        await vi.advanceTimersByTimeAsync(300000);
        expect(sockets).toHaveLength(1);
        expect(feed.current()).toEqual(INITIAL_PRESENCE);
        latestSocket().open();
        latestSocket().message(JSON.stringify(snapshot));
        await vi.advanceTimersByTimeAsync(300000);
        expect(feed.current()).toEqual(Live.make({ snapshot }));
        expect(sockets).toHaveLength(1);
        await Effect.runPromise(Fiber.interrupt(feed.fiber));
        expect(latestSocket().closed).toBe(true);
    },
);

it("isolates feed lifetimes and bounds delivery of a synchronous playback burst", async () => {
    const first = connect("ws://first/presence");
    const second = connect("ws://second/presence");
    await vi.advanceTimersByTimeAsync(0);
    const socket = sockets.find((candidate) => candidate.url === "ws://first/presence");

    if (socket === undefined) throw new Error("missing first connection");
    socket.open();

    for (let index = 0; index < 1000; index++)
        socket.message(
            JSON.stringify({ ...snapshot, song: { ...snapshot.song, title: `Track ${index}` } }),
        );
    await vi.advanceTimersByTimeAsync(0);
    expect(
        Option.flatMapNullishOr(lastKnownSnapshot(first.current()), ({ song }) => song?.title),
    ).toEqual(Option.some("Track 999"));
    expect(first.states.length).toBeLessThanOrEqual(2);
    expect(second.current()).toEqual(INITIAL_PRESENCE);
    await Effect.runPromise(Fiber.interrupt(first.fiber));
    expect(socket.closed).toBe(true);
    expect(sockets.find((candidate) => candidate.url === "ws://second/presence")?.closed).toBe(
        false,
    );
});

describe("reconnect supervisor on the test clock", () => {
    beforeEach(() => {
        vi.useRealTimers();
    });

    const failLatest = Effect.sync(() => {
        latestSocket().open();
        latestSocket().dispatchEvent(new Event("error"));
    });

    // Fails the live connection, then counts whole test-clock seconds until the next socket opens.
    const measureReconnect = Effect.gen(function* () {
        const count = sockets.length;

        yield* failLatest;

        const reconnectedAt = yield* Effect.findFirst(
            Array.from({ length: 60 }, (_, index) => index + 1),
            () =>
                TestClock.adjust(Duration.seconds(1)).pipe(
                    Effect.map(() => sockets.length > count),
                ),
        );

        return Option.getOrElse(reconnectedAt, () => Number.POSITIVE_INFINITY);
    });

    const measureReconnects = (times: number) =>
        Effect.forEach(Array.from({ length: times }), () => measureReconnect);

    const supervise = <A>(endpoint: string, scenario: Effect.Effect<A>) =>
        Effect.runPromise(
            Effect.gen(function* () {
                yield* presenceStream(endpoint).pipe(Stream.runDrain, Effect.forkScoped);
                yield* TestClock.adjust(Duration.zero);

                return yield* scenario;
            }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
        );

    it("waits 1, 2, 4, 8, 16, 30 and 30 seconds between failed connections", async () => {
        const delays = await supervise("ws://cadence/presence", measureReconnects(7));

        expect(delays).toEqual([1, 2, 4, 8, 16, 30, 30]);
    });

    it("restarts the backoff at 1 second after a connection delivers a frame", async () => {
        const delays = await supervise(
            "ws://reset/presence",
            Effect.gen(function* () {
                const before = yield* measureReconnects(4);

                latestSocket().open();
                latestSocket().message(JSON.stringify(snapshot));
                yield* TestClock.adjust(Duration.zero);

                return [...before, ...(yield* measureReconnects(2))];
            }),
        );

        expect(delays).toEqual([1, 2, 4, 8, 1, 2]);
    });

    it("keeps reconnecting every 30 seconds for hours of failures", async () => {
        const delays = await supervise("ws://forever/presence", measureReconnects(365));

        expect(delays.slice(5)).toEqual(Array.from({ length: 360 }, () => 30));
        expect(sockets).toHaveLength(366);
    });
});
