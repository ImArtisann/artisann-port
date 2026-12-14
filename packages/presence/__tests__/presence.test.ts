import { describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { decodeDiscordPresence, findSongCandidate, presenceStatus } from "../src/activity.ts";
import type { DiscordActivity, DiscordPresence } from "../src/activity.ts";
import { mergePresence, withFreshness } from "../src/presence.ts";
import type { PresenceSnapshot } from "../src/schema.ts";

const observedAt = new Date("2026-09-08T03:00:00.000Z");

const previous: PresenceSnapshot = {
    status: "online",
    song: {
        title: "Previous song",
        artist: "Previous artist",
        url: "https://music.youtube.com/watch?v=previous",
        artworkUrl: null,
    },
    playback: "playing",
    updatedAt: observedAt.toISOString(),
    stale: false,
};

describe("Gateway presence decode", () => {
    it("decodes the original Gateway object and preserves details_url", async () => {
        const presence = await Effect.runPromise(
            decodeDiscordPresence({
                status: "online",
                activities: [
                    {
                        name: "YouTube Music",
                        type: 2,
                        details: "Song",
                        state: "Artist",
                        details_url: "https://music.youtube.com/watch?v=x",
                    },
                ],
            }),
        );

        expect(presence.activities[0]?.details_url).toBe("https://music.youtube.com/watch?v=x");
    });

    it("rejects a missing or unrecognized status at the boundary", async () => {
        expect(
            Result.isFailure(
                await Effect.runPromise(Effect.result(decodeDiscordPresence({ activities: [] }))),
            ),
        ).toBe(true);
        expect(
            Result.isFailure(
                await Effect.runPromise(
                    Effect.result(decodeDiscordPresence({ status: "invisible", activities: [] })),
                ),
            ),
        ).toBe(true);
    });

    it("rejects a presence without an activities array", async () => {
        expect(
            Result.isFailure(
                await Effect.runPromise(Effect.result(decodeDiscordPresence({ status: "online" }))),
            ),
        ).toBe(true);
    });

    it("narrows only recognized statuses", () => {
        const presence: DiscordPresence = { status: "idle", activities: [] };
        expect(presenceStatus(presence)).toBe("idle");
    });
});

describe("last-song cache", () => {
    it("retains the previous song when Discord goes offline without music", () => {
        const snapshot = mergePresence(
            Option.some(previous),
            { status: "offline", activities: [{ name: "Custom Status", type: 4, state: "Away" }] },
            observedAt,
        );

        expect(snapshot.status).toBe("offline");
        expect(snapshot.song).toEqual(previous.song);
        expect(snapshot.playback).toBe("last-played");
    });

    it("finds paused YouTube Music after unrelated activities and replaces the cached song", () => {
        const snapshot = mergePresence(
            Option.some(previous),
            {
                status: "dnd",
                activities: [
                    { name: "A game", type: 0 },
                    {
                        name: "YouTube Music",
                        type: 2,
                        details: "New song",
                        state: "New artist",
                        details_url: "https://music.youtube.com/watch?v=new",
                        assets: {
                            small_text: "Paused",
                            large_image:
                                "mp:external/hash/%3Fquality%3Dhigh/https/i.ytimg.com/vi/new/default.jpg",
                        },
                    },
                ],
            },
            observedAt,
        );

        expect(snapshot.status).toBe("dnd");
        expect(snapshot.playback).toBe("paused");
        expect(snapshot.song).toEqual({
            title: "New song",
            artist: "New artist",
            url: "https://music.youtube.com/watch?v=new",
            artworkUrl:
                "https://media.discordapp.net/external/hash/%3Fquality%3Dhigh/https/i.ytimg.com/vi/new/default.jpg",
        });
    });

    it("does not replace a cached song with an incomplete or unsafe activity", () => {
        const snapshot = mergePresence(
            Option.some(previous),
            {
                status: "online",
                activities: [
                    { name: "YouTube Music", type: 2, details: "Missing link", state: "Artist" },
                    {
                        name: "YouTube Music",
                        type: 2,
                        details: "Unsafe link",
                        state: "Artist",
                        details_url: "javascript:alert(1)",
                    },
                ],
            },
            observedAt,
        );

        expect(snapshot.song).toEqual(previous.song);
        expect(snapshot.playback).toBe("last-played");
    });

    it("keeps the first genuine song when a later activity is not a song", () => {
        const snapshot = mergePresence(
            Option.some(previous),
            {
                status: "online",
                activities: [
                    {
                        name: "YouTube Music",
                        type: 2,
                        details: "First",
                        state: "Artist",
                        details_url: "https://music.youtube.com/watch?v=first",
                    },
                    { name: "Spotify", type: 2, details: "Later", state: "Other" },
                ],
            },
            observedAt,
        );

        expect(snapshot.song?.title).toBe("First");
        expect(snapshot.playback).toBe("playing");
    });

    it("produces none only when no song was ever stored", () => {
        const snapshot = mergePresence(
            Option.none(),
            { status: "offline", activities: [] },
            observedAt,
        );

        expect(snapshot.playback).toBe("none");
        expect(snapshot.song).toBeNull();
    });

    it("finds the song candidate across all activities", () => {
        const candidate = findSongCandidate({
            status: "online",
            activities: [
                { name: "Custom Status", type: 4 },
                {
                    name: "YouTube Music",
                    type: 2,
                    details: "Now",
                    state: "Who",
                    details_url: "https://music.youtube.com/watch?v=now",
                },
            ],
        });

        expect(Option.map(candidate, ({ song }) => song.title)).toEqual(Option.some("Now"));
        expect(Option.map(candidate, ({ playback }) => playback)).toEqual(Option.some("playing"));
    });
});

describe("freshness window", () => {
    it("stops claiming live presence when stale without losing the song", () => {
        const snapshot = withFreshness(previous, new Date("2026-09-08T03:02:31.000Z"));

        expect(snapshot.status).toBeNull();
        expect(snapshot.stale).toBe(true);
        expect(snapshot.song).toEqual(previous.song);
        expect(snapshot.playback).toBe("last-played");
    });

    it("keeps the snapshot fresh inside the 150-second window", () => {
        const snapshot = withFreshness(previous, new Date("2026-09-08T03:02:30.000Z"));

        expect(snapshot.stale).toBe(false);
        expect(snapshot.status).toBe("online");
    });

    it("treats a corrupt timestamp as stale", () => {
        const snapshot = withFreshness(
            { ...previous, updatedAt: "not a timestamp" },
            new Date("2026-09-08T03:00:01.000Z"),
        );

        expect(snapshot.stale).toBe(true);
        expect(snapshot.song).toEqual(previous.song);
    });
});

describe("track timing and history", () => {
    const listening = (
        url: string,
        timestamps: DiscordActivity["timestamps"],
        paused = false,
    ): DiscordPresence => ({
        status: "online",
        activities: [
            {
                name: "YouTube Music",
                type: 2,
                details: "Song",
                state: "Artist",
                details_url: url,
                timestamps,
                assets: paused ? { small_text: "Paused" } : null,
            },
        ],
    });

    const start = Date.parse("2026-09-08T02:58:00.000Z");
    const end = Date.parse("2026-09-08T03:02:00.000Z");
    const url = "https://music.youtube.com/watch?v=timed";

    it("carries Discord's raw Gateway timestamps into the playing snapshot", async () => {
        const presence = await Effect.runPromise(
            decodeDiscordPresence({
                user: { id: "200000000000000002" },
                status: "online",
                client_status: { desktop: "online" },
                activities: [
                    {
                        name: "YouTube Music",
                        type: 2,
                        details: "Song",
                        state: "Artist",
                        details_url: url,
                        timestamps: { start, end },
                    },
                ],
            }),
        );

        const snapshot = mergePresence(Option.none(), presence, observedAt);

        expect(snapshot).toMatchObject({ playback: "playing", startedAt: start, endsAt: end });
        expect(snapshot.pausedAt).toBeUndefined();
    });

    it("never invents timing: seconds values, inverted ends, and missing stamps are dropped", () => {
        const seconds = mergePresence(
            Option.none(),
            listening(url, { start: start / 1000 }),
            observedAt,
        );

        expect(seconds.startedAt).toBeUndefined();

        const inverted = mergePresence(
            Option.none(),
            listening(url, { start, end: start }),
            observedAt,
        );

        expect(inverted.startedAt).toBe(start);
        expect(inverted.endsAt).toBeUndefined();

        const missing = mergePresence(Option.none(), listening(url, null), observedAt);
        expect(Object.keys(missing)).not.toContain("startedAt");
        expect(Object.keys(missing)).not.toContain("endsAt");
        expect(Object.keys(missing)).not.toContain("pausedAt");
    });

    it("retains the playing timestamps on pause and keeps the first observed pause time", () => {
        const playing = mergePresence(Option.none(), listening(url, { start, end }), observedAt);
        const pausedAt = new Date(observedAt.getTime() + 5_000);
        const paused = mergePresence(Option.some(playing), listening(url, null, true), pausedAt);

        expect(paused).toMatchObject({
            playback: "paused",
            startedAt: start,
            endsAt: end,
            pausedAt: pausedAt.getTime(),
        });

        const later = mergePresence(
            Option.some(paused),
            listening(url, null, true),
            new Date(end + 60_000),
        );

        expect(later.pausedAt).toBe(pausedAt.getTime());
        expect(later.startedAt).toBe(start);
    });

    it("drops timing when music stops and records the previous track in history", () => {
        const playing = mergePresence(
            Option.some(previous),
            listening(url, { start, end }),
            observedAt,
        );

        expect(playing.history).toEqual([previous.song]);

        const stopped = mergePresence(
            Option.some(playing),
            { status: "online", activities: [] },
            observedAt,
        );

        expect(stopped).toEqual({
            status: "online",
            song: playing.song,
            playback: "last-played",
            updatedAt: observedAt.toISOString(),
            stale: false,
            history: [previous.song],
        });
    });

    it("drops timing but keeps history once the snapshot is stale", () => {
        const playing = mergePresence(
            Option.some(previous),
            listening(url, { start, end }),
            observedAt,
        );

        expect(withFreshness(playing, new Date("2026-09-08T03:02:31.000Z"))).toEqual({
            status: null,
            song: playing.song,
            playback: "last-played",
            updatedAt: observedAt.toISOString(),
            stale: true,
            history: [previous.song],
        });
    });
});
