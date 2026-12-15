/**
 * The presence logic, independent of any transport.
 *
 * {@link mergePresence} and {@link withFreshness} are pure: the bot calls
 * them with a presence it decoded from the Discord Gateway and the snapshot
 * it loaded from storage, and writes the result itself. Every failure path in
 * the bot leaves the stored snapshot untouched, so a Gateway outage or a
 * Discord client going offline can never erase the last song.
 */
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PRESENCE_STALE_AFTER_MS } from "./config.ts";
import { findSongCandidate, presenceStatus } from "./activity.ts";
import type { DiscordPresence, SongCandidate } from "./activity.ts";
import { MAX_PRESENCE_HISTORY, PresenceSnapshot, type PresenceSong } from "./schema.ts";

const STALE_AFTER = Duration.millis(PRESENCE_STALE_AFTER_MS);

const isCurrentTrack = Schema.is(PresenceSnapshot.fields.playback.pick(["playing", "paused"]));

const isPaused = Schema.is(PresenceSnapshot.fields.playback.pick(["paused"]));

/** Two songs are the same track when they link to the same URL. */
function sameTrack(left: PresenceSong, right: PresenceSong): boolean {
    return left.url === right.url;
}

/**
 * The previous distinct tracks after `next` replaces `previous.song`, newest
 * first. The outgoing song is pushed only when the track actually changes;
 * duplicates and the current track are removed and the list is capped.
 */
export function nextPresenceHistory(
    previous: Option.Option<PresenceSnapshot>,
    next: Option.Option<PresenceSong>,
): ReadonlyArray<PresenceSong> {
    const isNext = (song: PresenceSong) =>
        Option.exists(next, (current) => sameTrack(song, current));

    const outgoing = Option.flatMapNullishOr(previous, (snapshot) => snapshot.song).pipe(
        Option.filter((song) => !isNext(song)),
    );

    const stored = Option.match(previous, {
        onNone: () => [],
        onSome: (snapshot) => snapshot.history ?? [],
    });

    return Arr.take(
        Arr.dedupeWith(
            Arr.filter([...Option.toArray(outgoing), ...stored], (song) => !isNext(song)),
            sameTrack,
        ),
        MAX_PRESENCE_HISTORY,
    );
}

/** Omit an empty history so snapshots stay byte-compatible with older readers. */
export function historyField(
    history: ReadonlyArray<PresenceSong>,
): Pick<PresenceSnapshot, "history"> {
    return Arr.isReadonlyArrayNonEmpty(history) ? { history } : {};
}

/** Discord's track start and end as snapshot keys, omitted when unknown. */
function trackTiming(
    startedAt: Option.Option<number>,
    endsAt: Option.Option<number>,
): Pick<PresenceSnapshot, "startedAt" | "endsAt"> {
    return {
        ...Option.match(startedAt, {
            onNone: () => ({}),
            onSome: (value) => ({ startedAt: value }),
        }),
        ...Option.match(endsAt, { onNone: () => ({}), onSome: (value) => ({ endsAt: value }) }),
    };
}

/**
 * Timing for a song Discord reports right now. A playing song carries
 * Discord's timestamps. A paused song keeps the timestamps reported while
 * that track played, plus `pausedAt`, the observation time of the first
 * paused report.
 */
function liveTiming(
    previous: Option.Option<PresenceSnapshot>,
    candidate: SongCandidate,
    observedAt: Date,
): Pick<PresenceSnapshot, "startedAt" | "endsAt" | "pausedAt"> {
    if (!isPaused(candidate.playback)) return trackTiming(candidate.startedAt, candidate.endsAt);

    // Discord's timestamps describe the last playing stretch, if it still
    // sends any; the stored ones win while the same track stays current.
    const continuing = Option.filter(
        previous,
        (snapshot) =>
            isCurrentTrack(snapshot.playback) &&
            snapshot.song !== null &&
            sameTrack(snapshot.song, candidate.song),
    );

    const timing = Option.match(
        Option.filter(continuing, (snapshot) => snapshot.startedAt !== undefined),
        {
            onNone: () => trackTiming(candidate.startedAt, candidate.endsAt),
            onSome: (snapshot) =>
                trackTiming(
                    Option.fromUndefinedOr(snapshot.startedAt),
                    Option.fromUndefinedOr(snapshot.endsAt),
                ),
        },
    );

    const pausedAt = continuing.pipe(
        Option.filter((snapshot) => isPaused(snapshot.playback)),
        Option.flatMapNullishOr((snapshot) => snapshot.pausedAt),
        Option.getOrElse(() => observedAt.getTime()),
    );

    return { ...timing, pausedAt };
}

/**
 * A song kept from an earlier observation is `last-played`; a store that has
 * never held a song is `none`.
 */
function retainedSong(
    song: Option.Option<PresenceSong>,
): Pick<PresenceSnapshot, "song" | "playback"> {
    return {
        song: Option.getOrNull(song),
        playback: Option.isSome(song) ? "last-played" : "none",
    };
}

/**
 * Merge a freshly observed presence with the snapshot already stored.
 *
 * A song Discord reports right now wins, paused included — a paused track is
 * the current track. With no valid YouTube Music activity the previously
 * stored song is retained and demoted to `last-played`, which is what keeps
 * the widget populated while the desktop client is closed. Only a store that
 * has genuinely never held a song produces `none`. Last-played songs carry no
 * timing; the history lists the previous distinct tracks.
 */
export function mergePresence(
    previous: Option.Option<PresenceSnapshot>,
    presence: DiscordPresence,
    observedAt: Date,
): PresenceSnapshot {
    const candidate = findSongCandidate(presence);

    const current = Option.match(candidate, {
        onNone: () => retainedSong(Option.flatMapNullishOr(previous, (snapshot) => snapshot.song)),
        onSome: ({ song, playback }) => ({ song, playback }),
    });

    return {
        status: presenceStatus(presence),
        song: current.song,
        playback: current.playback,
        updatedAt: observedAt.toISOString(),
        stale: false,
        ...Option.match(candidate, {
            onNone: () => ({}),
            onSome: (live) => liveTiming(previous, live, observedAt),
        }),
        ...historyField(nextPresenceHistory(previous, Option.fromNullOr(current.song))),
    };
}

/**
 * Apply the freshness window to a stored snapshot.
 *
 * A stale snapshot keeps its song and history — that is the whole point of
 * storing them — but loses its status, its live playback state, and its track
 * timing. The reader can then never present a status the bot stopped
 * confirming as if it were live.
 */
export function withFreshness(snapshot: PresenceSnapshot, now: Date): PresenceSnapshot {
    const refreshed = Option.flatMap(Option.fromNullOr(snapshot.updatedAt), (value) =>
        DateTime.make(value),
    );

    const fresh = Option.exists(refreshed, (updatedAt) =>
        Duration.isLessThanOrEqualTo(
            Duration.millis(now.getTime() - DateTime.toEpochMillis(updatedAt)),
            STALE_AFTER,
        ),
    );

    if (fresh) return { ...snapshot, stale: false };

    return {
        status: null,
        ...retainedSong(Option.fromNullOr(snapshot.song)),
        updatedAt: snapshot.updatedAt,
        stale: true,
        ...historyField(snapshot.history ?? []),
    };
}
