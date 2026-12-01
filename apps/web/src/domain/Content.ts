import { SiteContent } from "@artisann-port/portfolio-domain/content";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const ProjectKind = Schema.Literals(["apps", "openSource"]);

export type ProjectKind = typeof ProjectKind.Type;

/** A `PublishedContent` state: the site's content and the revision that published it. */
export const PublishedState = Schema.Struct({ content: SiteContent, revision: Schema.Finite });

export type PublishedState = typeof PublishedState.Type;

/** Content as one source delivered it, with the time it arrived. */
export interface ContentReading {
    readonly content: SiteContent;
    readonly receivedAt: number;
}

/** Both content transports carry the authority's monotonic `updatedAt`. */
export const isOlderContent = (current: SiteContent, next: SiteContent): boolean =>
    current.updatedAt !== null && (next.updatedAt === null || next.updatedAt < current.updatedAt);

/**
 * The content the page shows: the content it was rendered with, replaced by each reading in the
 * order it arrived unless that reading is older. An equal `updatedAt` is the authority's latest
 * word, so it applies.
 */
export const currentContent = (
    initial: SiteContent,
    readings: ReadonlyArray<ContentReading>,
): SiteContent =>
    readings
        .toSorted((first, second) => first.receivedAt - second.receivedAt)
        .reduce(
            (current, { content }) => (isOlderContent(current, content) ? current : content),
            initial,
        );

/**
 * One read of a polled source: content older than the newest it delivered so far is replaced by
 * that newest, so a lagging read can't take back content the page already showed.
 */
export const keepNewestContent = (
    newest: Option.Option<SiteContent>,
    next: SiteContent,
): readonly [SiteContent, Option.Option<SiteContent>] =>
    Option.match(newest, {
        onNone: () => [next, Option.some(next)],
        onSome: (kept) => (isOlderContent(kept, next) ? [kept, newest] : [next, Option.some(next)]),
    });

/** No revision has been seen yet. */
export const NO_REVISION = -1;

/**
 * One step of the watch: a state older than the newest revision delivered so far is dropped, so
 * a reconnect can never move the page back to an older revision.
 */
export const keepNewestRevision = (
    newest: number,
    state: PublishedState,
): readonly [number, ReadonlyArray<PublishedState>] =>
    state.revision < newest ? [newest, []] : [state.revision, [state]];
