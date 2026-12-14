import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { PRESENCE_STALE_AFTER_MS, PRESENCE_WEBSOCKET_PATH } from "@artisann-port/presence/config";
import {
    type PresenceSnapshot as Snapshot,
    MAX_PRESENCE_HISTORY,
} from "@artisann-port/presence/schema";
import { presenceStream, PresenceState } from "./lib/presence-client.ts";

// A span longer than this is a broken timestamp, not a track length.
const longestTrackMs = 12 * 60 * 60_000;

const historyKey = "studio.recent-tracks.v1";

const keptTracks = MAX_PRESENCE_HISTORY;

const Artwork = Schema.String.check(
    Schema.isPattern(
        /^https:\/\/(?:(?:yt3|lh3)\.googleusercontent\.com|yt3\.ggpht\.com|i9?\.ytimg\.com|cdn\.discordapp\.com|media\.discordapp\.net)\//,
    ),
);

const isArtwork = Schema.is(Artwork);

export const Song = Schema.Struct({
    title: Schema.NonEmptyString,
    artist: Schema.NonEmptyString,
    url: Schema.NonEmptyString.check(
        Schema.isPattern(/^https:\/\/(?:(?:(?:music|www|m)\.)?youtube\.com|youtu\.be)\//),
    ),
    artworkUrl: Schema.NullOr(Artwork),
});

export type Song = typeof Song.Type;

const Status = Schema.Literals(["online", "dnd", "idle", "offline"]);

const Playback = Schema.Literals(["playing", "paused", "last-played", "none"]);

export const Link = Schema.Literals(["connecting", "live", "stale", "disconnected"]);

export type Link = typeof Link.Type;

export const Timeline = Schema.Struct({
    startedAt: Schema.Finite,
    endsAt: Schema.NullOr(Schema.Finite),
    pausedAt: Schema.NullOr(Schema.Finite),
});

export type Timeline = typeof Timeline.Type;

const Tracks = Schema.Array(Song).check(Schema.isMaxLength(keptTracks));

/**
 * What the studio shows of Jake's Discord presence.
 *
 * `link` says how trustworthy the rest is: only `live` carries a status, a seat and a `now` song.
 * `now` is the song Discord reports right now, playing or paused. `track` is the song the screen
 * shows: `now`, or the last song observed when nothing is playing or the feed isn't live.
 * `playback` describes `track`. `history` holds earlier songs, newest first, without `track`.
 * Timestamps are epoch milliseconds.
 */
export const Activity = Schema.Struct({
    seated: Schema.Boolean,
    now: Schema.NullOr(Song),
    link: Link,
    status: Schema.NullOr(Status),
    playback: Playback,
    track: Schema.NullOr(Song),
    timeline: Schema.NullOr(Timeline),
    history: Tracks,
    updatedAt: Schema.NullOr(Schema.Finite),
});

export type Activity = typeof Activity.Type;

export const emptyDesk: Activity = {
    seated: false,
    now: null,
    link: "connecting",
    status: null,
    playback: "none",
    track: null,
    timeline: null,
    history: [],
    updatedAt: null,
};

// Artwork from an unknown host is dropped, not trusted; the song itself stays.
const WireArtwork = Schema.NullOr(Schema.String).pipe(
    Schema.decodeTo(
        Schema.NullOr(Artwork),
        SchemaTransformation.transform({
            decode: (value) => (value !== null && isArtwork(value) ? value : null),
            encode: (value) => value,
        }),
    ),
);

const WireSong = Schema.Struct({ ...Song.fields, artworkUrl: WireArtwork });

const decodeSong = Schema.decodeUnknownOption(WireSong);

const decodeTracks = Schema.decodeUnknownOption(Schema.fromJsonString(Tracks));

const encodeTracks = Schema.encodeOption(Schema.fromJsonString(Tracks));

const sameTracks = Schema.toEquivalence(Tracks);

function loadTracks(): readonly Song[] {
    const stored = Result.try(() => localStorage.getItem(historyKey));

    return Result.isSuccess(stored) ? Option.getOrElse(decodeTracks(stored.success), () => []) : [];
}

function saveTracks(tracks: readonly Song[]): void {
    const encoded = encodeTracks(tracks);

    // Private browsing can deny storage; the live connection still owns an in-memory history.
    if (Option.isSome(encoded)) {
        Result.try(() => localStorage.setItem(historyKey, encoded.value));
    }
}

function newestFirst(...lists: ReadonlyArray<readonly Song[]>): readonly Song[] {
    return Arr.take(
        Arr.dedupeWith(Arr.flatten(lists), (a, b) => a.url === b.url),
        keptTracks,
    );
}

/**
 * Folds one snapshot into the observed tracks. The server's persisted history leads when it is
 * sent; songs only this browser observed are older, so they fill the remaining places.
 */
function observe(
    recent: readonly Song[],
    song: Activity["track"],
    history: Snapshot["history"],
): readonly Song[] {
    const current = song === null ? [] : [song];

    if (history === undefined || history === null) {
        return song === null ? recent : newestFirst(current, recent);
    }

    return newestFirst(current, Arr.getSomes(Arr.map(history, (item) => decodeSong(item))), recent);
}

function earlier(recent: readonly Song[], track: Activity["track"]): readonly Song[] {
    const rest = track === null ? recent : Arr.filter(recent, (song) => song.url !== track.url);

    return Arr.take(rest, keptTracks - 1);
}

function timelineOf(
    { startedAt, endsAt, pausedAt }: Snapshot,
    paused: boolean,
): Activity["timeline"] {
    if (startedAt === undefined || startedAt === null) {
        return null;
    }

    const end =
        endsAt !== undefined &&
        endsAt !== null &&
        endsAt > startedAt &&
        endsAt - startedAt <= longestTrackMs
            ? endsAt
            : null;

    if (!paused) {
        return { startedAt, endsAt: end, pausedAt: null };
    }

    // A paused song without its pause time has no known position.
    return pausedAt !== undefined && pausedAt !== null && pausedAt >= startedAt
        ? { startedAt, endsAt: end, pausedAt }
        : null;
}

function liveActivity(
    frame: Snapshot,
    song: Activity["track"],
    recent: readonly Song[],
    updatedAt: number,
): Activity {
    const { status, playback } = frame;

    const now =
        (playback === "playing" || playback === "paused") && status !== "offline" ? song : null;

    return {
        seated: status === "online" || status === "dnd",
        now,
        link: "live",
        status,
        playback: now !== null ? playback : song !== null ? "last-played" : "none",
        track: song,
        timeline: now === null ? null : timelineOf(frame, playback === "paused"),
        history: earlier(recent, song),
        updatedAt,
    };
}

function retainedActivity(
    link: Exclude<Link, "live">,
    recent: readonly Song[],
    updatedAt: Activity["updatedAt"],
): Activity {
    const track = Option.getOrNull(Arr.head(recent));

    return {
        seated: false,
        now: null,
        link,
        status: null,
        playback: track === null ? "none" : "last-played",
        track,
        timeline: null,
        history: earlier(recent, track),
        updatedAt,
    };
}

export const activityStream = Stream.suspend(() => {
    const url = new URL(PRESENCE_WEBSOCKET_PATH, location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    let recent = loadTracks();

    const update = (snapshot: Snapshot) => {
        const song =
            snapshot.playback === "none" ? null : Option.getOrNull(decodeSong(snapshot.song));

        const tracks = observe(recent, song, snapshot.history);

        if (!sameTracks(tracks, recent)) {
            recent = tracks;
            saveTracks(recent);
        }

        const epoch = snapshot.updatedAt === null ? Number.NaN : Date.parse(snapshot.updatedAt);
        const updatedAt = Number.isFinite(epoch) ? epoch : null;
        const stale = retainedActivity("stale", recent, updatedAt);

        if (snapshot.stale || snapshot.status === null || updatedAt === null)
            return Stream.succeed(stale);

        return Stream.fromEffect(Clock.currentTimeMillis).pipe(
            Stream.flatMap((now) => {
                const remaining = Math.min(
                    PRESENCE_STALE_AFTER_MS,
                    updatedAt + PRESENCE_STALE_AFTER_MS - now,
                );

                if (remaining <= 0) return Stream.succeed(stale);

                return Stream.concat(
                    Stream.succeed(liveActivity(snapshot, song, recent, updatedAt)),
                    Stream.fromEffect(Effect.as(Effect.sleep(Duration.millis(remaining)), stale)),
                );
            }),
        );
    };

    const connect = () => Stream.succeed(retainedActivity("connecting", recent, null));

    const feed = presenceStream(url.href).pipe(
        Stream.switchMap(
            PresenceState.match({
                Connecting: connect,
                Live: ({ snapshot }) => update(snapshot),
                Stale: ({ snapshot }) => update(snapshot),
                Failed: ({ lastKnown }) => {
                    const observed = Option.flatMapNullishOr(
                        lastKnown,
                        ({ updatedAt }) => updatedAt,
                    );

                    const epoch = Option.map(observed, Date.parse);

                    return Stream.succeed(
                        retainedActivity(
                            "disconnected",
                            recent,
                            Option.getOrNull(Option.filter(epoch, Number.isFinite)),
                        ),
                    );
                },
            }),
        ),
    );

    return Stream.concat(connect(), feed);
});
