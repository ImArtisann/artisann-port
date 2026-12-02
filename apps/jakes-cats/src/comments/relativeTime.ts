import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";

const MINUTE_S = 60;

const HOUR_S = 60 * MINUTE_S;

const DAY_S = 24 * HOUR_S;

const WEEK_S = 7 * DAY_S;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "3m ago" style label for an instant as seen at `now`; a short date past a week. */
export function relativeTime(at: DateTime.Utc, now: DateTime.Utc): string {
    const seconds = Math.max(0, Math.floor(Duration.toSeconds(DateTime.distance(at, now))));

    if (seconds < MINUTE_S) return "just now";

    if (seconds < HOUR_S) return `${Math.floor(seconds / MINUTE_S)}m ago`;

    if (seconds < DAY_S) return `${Math.floor(seconds / HOUR_S)}h ago`;

    if (seconds < WEEK_S) return `${Math.floor(seconds / DAY_S)}d ago`;
    const parts = DateTime.toPartsUtc(at);

    return `${MONTHS[parts.month - 1]} ${parts.day}, ${parts.year}`;
}
