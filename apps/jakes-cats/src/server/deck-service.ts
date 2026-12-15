/**
 * The deck, the leaderboard, and one photo's page. Every photo comes from the
 * shared R2 bucket's managed keys, so a deleted (or never uploaded) object
 * never ranks and never gets a page. D1 reads the active source or Domain
 * projection, while authoritative post-handoff comments come from the model.
 * Every deck read shuffles the current live collection again.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import { collectPhotos, photoUrl, readPhotos } from "@artisann-port/presence/photos";
import {
    LEADERBOARD_SIZE,
    SITE_PHOTO_TAG,
    CatPhotoKey,
    catPhotoKeyOf,
    type DeckPayload,
    type DeckPhoto,
    type LeaderboardEntry,
    type LeaderboardPayload,
    type PhotoDetail,
    type PhotoId,
} from "#domain/Contracts";
import type { PhotosR2ReadBinding } from "../env.ts";
import { HeartsService } from "./hearts-service.ts";
import type { VisitorId } from "./visitor.ts";

export class DeckError extends Schema.TaggedError<DeckError, { readonly brand: unique symbol }>()(
    "Deck.Error",
    {
        operation: Schema.Literals(["deck.read", "leaderboard.read", "photo.read"]),
        cause: Schema.optional(Schema.Defect()),
    },
) {}

/** The requested id names no managed cat photo present in the bucket. */
export class PhotoNotFound extends Schema.TaggedError<
    PhotoNotFound,
    { readonly brand: unique symbol }
>()("Deck.PhotoNotFound", {
    id: Schema.String,
    cause: Schema.optional(Schema.Defect()),
}) {}

/** The read-only assets bucket surface; Portfolio alone owns mutations. */
export class PhotosBinding extends Context.Service<PhotosBinding, PhotosR2ReadBinding>()(
    "Photos.Binding",
) {}

/** The public host photo URLs are built from. */
export interface PhotosConfigValue {
    readonly assetsHost: string;
}

export class PhotosConfig extends Context.Service<PhotosConfig, PhotosConfigValue>()(
    "Photos.Config",
) {}

export interface DeckOperations {
    /** A freshly shuffled deck, read on every call, with this visitor's hearts. */
    readonly shuffled: (visitorId: VisitorId) => Effect.Effect<DeckPayload, DeckError>;
    /** The most-hearted photos present in the bucket, best first. */
    readonly leaderboard: (visitorId: VisitorId) => Effect.Effect<LeaderboardPayload, DeckError>;
    /** One photo's page, or `PhotoNotFound` when the bucket has no such cat photo. */
    readonly detail: (
        id: PhotoId,
        visitorId: VisitorId,
    ) => Effect.Effect<PhotoDetail, DeckError | PhotoNotFound>;
}

/** Fisher–Yates over Effect's Random, so the order is uniform and reproducible. */
const shuffle = Effect.fn("Deck.shuffle")(function* <A>(items: ReadonlyArray<A>) {
    const shuffled = [...items];

    yield* Effect.forEach(
        items
            .map((_, index) => index)
            .slice(1)
            .reverse(),
        (index) =>
            Random.nextIntBetween(0, index).pipe(
                Effect.map((target) => {
                    const held = shuffled[index];
                    const displaced = shuffled[target];

                    if (held === undefined || displaced === undefined) return;
                    shuffled[index] = displaced;
                    shuffled[target] = held;
                }),
            ),
        { discard: true },
    );

    return shuffled;
});

/** Native R2 + D1-backed deck. Acquisition captures bindings and config values. */
export class DeckService extends Context.Service<DeckService, DeckOperations>()("Deck.Service", {
    make: Effect.gen(function* () {
        const binding = yield* PhotosBinding;
        const config = yield* PhotosConfig;
        const hearts = yield* HeartsService;

        /** Every managed photo of this collection, straight from the bucket, by its cat key. */
        const listManaged = (operation: DeckError["operation"]) =>
            collectPhotos(SITE_PHOTO_TAG, (cursor) =>
                readPhotos(binding, SITE_PHOTO_TAG, cursor, config.assetsHost),
            ).pipe(
                Effect.flatMap(
                    Effect.forEach((photo) =>
                        Effect.map(Schema.decodeEffect(CatPhotoKey)(photo.key), (key) => ({
                            key,
                            url: photo.url,
                        })),
                    ),
                ),
                Effect.mapError((error) => new DeckError({ operation, cause: error })),
            );

        const shuffled = Effect.fn("Deck.shuffled")(function* (visitorId: VisitorId) {
            const photos = yield* listManaged("deck.read");

            const counts = yield* hearts
                .countsFor(SITE_PHOTO_TAG)
                .pipe(
                    Effect.mapError(
                        (error) => new DeckError({ operation: "deck.read", cause: error }),
                    ),
                );

            const hearted = yield* hearts
                .heartedBy(visitorId)
                .pipe(
                    Effect.mapError(
                        (error) => new DeckError({ operation: "deck.read", cause: error }),
                    ),
                );

            const deck: DeckPhoto[] = photos.map((photo) => ({
                key: photo.key,
                url: photo.url,
                likes: counts.get(photo.key) ?? 0,
                hearted: hearted.has(photo.key),
            }));

            return { photos: yield* shuffle(deck) } satisfies DeckPayload;
        });

        const leaderboard = Effect.fn("Deck.leaderboard")(function* (visitorId: VisitorId) {
            const photos = yield* listManaged("leaderboard.read");

            const counts = yield* hearts
                .countsFor(SITE_PHOTO_TAG)
                .pipe(
                    Effect.mapError(
                        (error) => new DeckError({ operation: "leaderboard.read", cause: error }),
                    ),
                );

            const hearted = yield* hearts
                .heartedBy(visitorId)
                .pipe(
                    Effect.mapError(
                        (error) => new DeckError({ operation: "leaderboard.read", cause: error }),
                    ),
                );

            // Rank only photos still in the bucket: a deleted leader drops out
            // before the limit, never consuming a slot a live photo could take.
            const eligible = photos
                .map((photo) => ({ photo, likes: counts.get(photo.key) ?? 0 }))
                .filter((entry) => entry.likes > 0)
                .sort(
                    (left, right) =>
                        right.likes - left.likes || right.photo.key.localeCompare(left.photo.key),
                )
                .slice(0, LEADERBOARD_SIZE);

            const entries: LeaderboardEntry[] = eligible.map((entry, index) => ({
                rank: index + 1,
                photo: {
                    key: entry.photo.key,
                    url: entry.photo.url,
                    likes: entry.likes,
                    hearted: hearted.has(entry.photo.key),
                },
            }));

            return { entries } satisfies LeaderboardPayload;
        });

        const detail = Effect.fn("Deck.detail")(function* (id: PhotoId, visitorId: VisitorId) {
            const key = catPhotoKeyOf(id);

            const object = yield* Effect.tryPromise({
                try: () => binding.head(key),
                catch: () => new DeckError({ operation: "photo.read" }),
            });

            if (object === null) return yield* new PhotoNotFound({ id });

            const urlOption = photoUrl(key, config.assetsHost);

            if (Option.isNone(urlOption)) return yield* new DeckError({ operation: "photo.read" });
            const url = urlOption.value;

            const counts = yield* hearts
                .countsFor(SITE_PHOTO_TAG)
                .pipe(
                    Effect.mapError(
                        (error) => new DeckError({ operation: "photo.read", cause: error }),
                    ),
                );

            const hearted = yield* hearts
                .heartedBy(visitorId)
                .pipe(
                    Effect.mapError(
                        (error) => new DeckError({ operation: "photo.read", cause: error }),
                    ),
                );

            const comments = yield* hearts
                .commentsFor(key, visitorId)
                .pipe(
                    Effect.mapError(
                        (error) => new DeckError({ operation: "photo.read", cause: error }),
                    ),
                );

            return {
                photo: {
                    key,
                    url,
                    likes: counts.get(key) ?? 0,
                    hearted: hearted.has(key),
                },
                comments,
            } satisfies PhotoDetail;
        });

        return { shuffled, leaderboard, detail };
    }),
}) {
    static readonly layer = Layer.effect(this, this.make);
}
