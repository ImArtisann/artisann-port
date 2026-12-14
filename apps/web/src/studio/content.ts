import { DEFAULT_SITE_CONTENT, SiteContent } from "@artisann-port/portfolio-domain/content";
import type { Weather } from "@artisann-port/presence/api";
import { ApiUnavailable, type NoteSubmissionError } from "@artisann-port/presence/api-errors";
import { GithubSnapshot } from "@artisann-port/presence/github-schema";
import type { NoteSubmissionAccepted, RawNoteSubmission } from "@artisann-port/presence/notes";
import { type Photo, PhotosError, type PhotoTag } from "@artisann-port/presence/photos";
import {
    isOlderContent,
    keepNewestContent,
    keepNewestRevision,
    NO_REVISION,
} from "#domain/Content";
import { Query } from "effect/ui";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { PublishedContentFeed } from "../content/services/PublishedContentFeed.ts";
import { portfolioRequests } from "../lib/api-client.ts";

/**
 * `live` came from the API or the published content watch, `saved` is the last good copy after a
 * failed read, and `offline` is the public seed document.
 */
export const Freshness = Schema.Literals(["live", "saved", "offline"]);

export type Freshness = typeof Freshness.Type;

export const SiteReading = Schema.Struct({ content: SiteContent, freshness: Freshness });

export type SiteReading = typeof SiteReading.Type;

export const GithubReading = Schema.Struct({ snapshot: GithubSnapshot, saved: Schema.Boolean });

export type GithubReading = typeof GithubReading.Type;

export class GithubUnavailable extends Schema.TaggedError<
    GithubUnavailable,
    { readonly brand: unique symbol }
>()("GithubUnavailable", {}) {}

/** Browser storage refused a read or write (private mode, quota, sandboxed frames). */
export class StorageUnavailable extends Schema.TaggedError<
    StorageUnavailable,
    { readonly brand: unique symbol }
>()("StorageUnavailable", {
    cause: Schema.Defect(),
}) {}

/** Every portfolio read belongs to this tag, so one reload refetches all of them. */
export const PortfolioTag = Query.Tag("portfolio");

/**
 * A last-good copy in localStorage, validated by `schema` on the way in and out. An unreadable
 * copy or a storage failure is logged and treated as no copy: the live value still renders
 * without it.
 */
export function savedCopy<A, I>(key: string, schema: Schema.Codec<A, I>) {
    const json = Schema.fromJsonString(schema);
    const decode = Schema.decodeUnknownEffect(json);
    const encode = Schema.encodeEffect(json);

    const storage = <B>(run: () => B) =>
        Effect.try({ try: run, catch: (cause) => new StorageUnavailable({ cause }) });

    return {
        read: storage(() => localStorage.getItem(key)).pipe(
            Effect.flatMap((text) =>
                Option.match(Option.fromNullOr(text), {
                    onNone: () => Effect.succeed(Option.none<A>()),
                    onSome: (saved) => Effect.map(decode(saved), Option.some),
                }),
            ),
            Effect.tapError((error) =>
                Effect.logWarning(`Saved copy ${key} is unreadable`, { error: error._tag }),
            ),
            Effect.orElseSucceed(() => Option.none<A>()),
        ),
        write: (value: A) =>
            encode(value).pipe(
                Effect.flatMap((text) => storage(() => localStorage.setItem(key, text))),
                Effect.tapError((error) =>
                    Effect.logWarning(`Could not save ${key}`, { error: error._tag }),
                ),
                Effect.ignore,
            ),
    };
}

export const InitialContent = Context.Reference<SiteContent>("portfolio/InitialContent", {
    defaultValue: () => DEFAULT_SITE_CONTENT,
});

const savedContent = savedCopy("artisann:studio:site-content", SiteContent);

const savedGithub = savedCopy("artisann:studio:github", GithubSnapshot);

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
 * The studio's portfolio reads and note delivery, through the provided client at the page's own
 * origin. Content never moves back to content older than the newest this service delivered, from
 * either the API or the published content watch.
 */
export class PortfolioApi extends Context.Service<
    PortfolioApi,
    {
        /** One read of the content API, or the newest or saved copy when it fails. */
        readonly content: Effect.Effect<SiteReading>;
        /** The content read now and every minute, merged with each published revision. */
        readonly contentUpdates: Stream.Stream<SiteReading>;
        readonly github: Effect.Effect<GithubReading, GithubUnavailable>;
        readonly weather: Effect.Effect<Weather, ApiUnavailable>;
        readonly photos: (tag: PhotoTag) => Effect.Effect<ReadonlyArray<Photo>, PhotosError>;
        readonly submitNote: (
            submission: RawNoteSubmission,
        ) => Effect.Effect<NoteSubmissionAccepted, NoteSubmissionError>;
    }
>()("portfolio/studio/PortfolioApi") {
    static readonly make = Effect.gen(function* () {
        const { readSiteContent, readGithub, readWeather, readPhotos, postNote } =
            yield* portfolioRequests;

        const feed = yield* PublishedContentFeed;
        const initial = yield* InitialContent;
        const newest = yield* Ref.make(Option.none<SiteContent>());

        const remember = (next: SiteContent) =>
            Ref.modify(newest, (kept) =>
                keepNewestContent(
                    Option.orElse(kept, () => Option.some(initial)),
                    next,
                ),
            ).pipe(
                Effect.tap(savedContent.write),
                Effect.map((shown): SiteReading => ({ content: shown, freshness: "live" })),
            );

        const fallback = Effect.flatMap(
            Ref.get(newest),
            Option.match({
                onSome: (kept) =>
                    Effect.succeed<SiteReading>({ content: kept, freshness: "saved" }),
                onNone: () =>
                    Effect.map(
                        savedContent.read,
                        Option.match({
                            onNone: (): SiteReading => ({
                                content: initial,
                                freshness: "offline",
                            }),
                            onSome: (saved): SiteReading => ({
                                content: isOlderContent(initial, saved) ? initial : saved,
                                freshness: "saved",
                            }),
                        }),
                    ),
            }),
        );

        const content = readSiteContent.pipe(
            Effect.flatMap(remember),
            Effect.tapError((error) =>
                Effect.logWarning("Live site content is unavailable", error.operation, error.cause),
            ),
            Effect.catch(() => fallback),
            Effect.withSpan("PortfolioApi.content"),
        );

        const published = supervised(feed.watch).pipe(
            Stream.mapAccum(() => NO_REVISION, keepNewestRevision),
            Stream.mapEffect((state) => remember(state.content)),
        );

        const contentUpdates = Stream.concat(
            Stream.fromEffect(
                Effect.map(Ref.get(newest), (kept): SiteReading => ({
                    content: Option.getOrElse(kept, () => initial),
                    freshness: "live",
                })),
            ),
            Stream.merge(
                Stream.fromEffectSchedule(content, Schedule.spaced("60 seconds")),
                published,
            ),
        );

        const github = readGithub.pipe(
            Effect.tap(savedGithub.write),
            Effect.map((live): GithubReading => ({ snapshot: live, saved: false })),
            Effect.tapError((error) =>
                Effect.logWarning("Live GitHub activity is unavailable", error.cause),
            ),
            Effect.catch(() =>
                Effect.flatMap(
                    savedGithub.read,
                    Option.match({
                        onNone: () => Effect.fail(new GithubUnavailable()),
                        onSome: (saved) =>
                            Effect.succeed<GithubReading>({ snapshot: saved, saved: true }),
                    }),
                ),
            ),
            Effect.withSpan("PortfolioApi.github"),
        );

        const weather = readWeather.pipe(
            Effect.tapError((error) =>
                Effect.logWarning("Dallas weather is unavailable", error.cause),
            ),
            Effect.mapError((error) => new ApiUnavailable({ operation: error.operation })),
            Effect.withSpan("PortfolioApi.weather"),
        );

        const photos = Effect.fn("PortfolioApi.photos")(function* (tag: PhotoTag) {
            return yield* readPhotos(tag).pipe(
                Effect.catchTag("PortfolioApiError", (cause) =>
                    Effect.fail(new PhotosError({ operation: "photos.list", cause })),
                ),
            );
        });

        return { content, contentUpdates, github, weather, photos, submitNote: postNote };
    });

    static readonly layer = Layer.effect(this, this.make);
}

/** Host without `www.`, as the portfolio shows links. */
export function hostOf(url: string): string {
    return Str.replace(new URL(url).hostname, /^www\./u, "");
}
