import { keepNewestRevision, NO_REVISION, PublishedState } from "#domain/Content";
import { Query } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { PublishedContentFeed } from "../content/services/PublishedContentFeed.ts";

/**
 * Reopens the watch 5 seconds after it ends, for the page's whole lifetime, with no cap: the page
 * must keep following published content, on AGENTS.md's "retry on a bounded cadence".
 */
const supervised = <A, E>(watch: Stream.Stream<A, E>): Stream.Stream<A> =>
    watch.pipe(
        Stream.catchCause((cause) =>
            Stream.fromEffectDrain(Effect.logWarning("The published content watch failed", cause)),
        ),
        Stream.concat(Stream.fromEffectDrain(Effect.sleep("5 seconds"))),
        Stream.forever,
    );

/**
 * The `PublishedContent` watch. It never moves back to an older revision, across reconnects
 * included.
 */
export class WatchPublishedContent extends Query.StreamService<WatchPublishedContent>()(
    "portfolio/WatchPublishedContent",
    { success: PublishedState },
) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const feed = yield* PublishedContentFeed;

            return () =>
                supervised(feed.watch).pipe(Stream.mapAccum(() => NO_REVISION, keepNewestRevision));
        }),
    );
}
