/**
 * The presence logic, independent of any transport.
 *
 * {@link mergePresence} and {@link withFreshness} are pure: the bot calls
 * them with a presence it decoded from the Discord Gateway and the snapshot
 * it loaded from storage, and writes the result itself. Every failure path in
 * the bot leaves the stored snapshot untouched, so a Gateway outage or a
 * Discord client going offline can never erase the last song.
 */
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import { PRESENCE_STALE_AFTER_MS } from "./config.ts";
import { findSongCandidate, presenceStatus } from "./activity.ts";
import type { DiscordPresence } from "./activity.ts";
import type { PresenceSnapshot, PresenceSong } from "./schema.ts";

const STALE_AFTER = Duration.millis(PRESENCE_STALE_AFTER_MS);

/**
 * A song kept from an earlier observation is `last-played`; a store that has
 * never held a song is `none`.
 */
function retainedSong(
    song: Option.Option<PresenceSong>,
): Pick<PresenceSnapshot, "song" | "playback"> {
    return Option.match(song, {
        onNone: () => ({ song: null, playback: "none" }),
        onSome: (kept) => ({ song: kept, playback: "last-played" }),
    });
}

/**
 * Merge a freshly observed presence with the snapshot already stored.
 *
 * A song Discord reports right now wins, paused included — a paused track is
 * the current track. With no valid YouTube Music activity the previously
 * stored song is retained and demoted to `last-played`, which is what keeps
 * the widget populated while the desktop client is closed. Only a store that
 * has genuinely never held a song produces `none`.
 */
export function mergePresence(
    previous: Option.Option<PresenceSnapshot>,
    presence: DiscordPresence,
    observedAt: Date,
): PresenceSnapshot {
    const current = Option.getOrElse(findSongCandidate(presence), () =>
        retainedSong(Option.flatMapNullishOr(previous, (snapshot) => snapshot.song)),
    );

    return {
        status: presenceStatus(presence),
        song: current.song,
        playback: current.playback,
        updatedAt: observedAt.toISOString(),
        stale: false,
    };
}

/**
 * Apply the freshness window to a stored snapshot.
 *
 * A stale snapshot keeps its song — that is the whole point of storing it —
 * but loses its status and its live playback state. The reader can then never
 * present a status the bot stopped confirming as if it were live.
 */
export function withFreshness(snapshot: PresenceSnapshot, now: Date): PresenceSnapshot {
    const fresh = Option.fromNullOr(snapshot.updatedAt).pipe(
        Option.flatMap((updatedAt) => DateTime.make(updatedAt)),
        Option.exists((updatedAt) =>
            Duration.isLessThanOrEqualTo(
                Duration.millis(now.getTime() - DateTime.toEpochMillis(updatedAt)),
                STALE_AFTER,
            ),
        ),
    );

    if (fresh) return { ...snapshot, stale: false };

    return {
        status: null,
        ...retainedSong(Option.fromNullOr(snapshot.song)),
        updatedAt: snapshot.updatedAt,
        stale: true,
    };
}
