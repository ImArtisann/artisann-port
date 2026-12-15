import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CatPhotoKey, type DeckPhoto } from "./Contracts.ts";

/**
 * What this visitor's hearts and the live counts tell about one photo, kept beside the fetched
 * photo so that a later fetch never loses them. Hearts are append-only, so a count only grows.
 */
export const Heart = Schema.Struct({
    /** The likes shown when the visitor sent a heart the server hasn't answered yet. */
    pending: Schema.NullOr(Schema.Finite),
    /** The server stored this visitor's heart. */
    hearted: Schema.Boolean,
    /** The newest count the server reported: a stored heart, a live count or a read-back. */
    likes: Schema.Finite,
});

export type Heart = typeof Heart.Type;

/** Each photo's `Heart`, by managed key. */
export const Hearts = Schema.Record(CatPhotoKey, Heart);

export type Hearts = typeof Hearts.Type;

const unheard: Heart = { pending: null, hearted: false, likes: 0 };

const heartOf = (hearts: Hearts, key: CatPhotoKey) => Option.fromNullishOr(hearts[key]);

const withHeart = (hearts: Hearts, key: CatPhotoKey, heart: Heart): Hearts => ({
    ...hearts,
    [key]: heart,
});

/** The photo as the visitor sees it: hearted while a heart is pending, at its newest count. */
export const showPhoto = (photo: DeckPhoto, hearts: Hearts): DeckPhoto =>
    Option.match(heartOf(hearts, photo.key), {
        onNone: () => photo,
        onSome: (heart) => ({
            ...photo,
            hearted: photo.hearted || heart.hearted || heart.pending !== null,
            likes: Math.max(
                photo.likes,
                heart.likes,
                heart.pending === null ? 0 : heart.pending + 1,
            ),
        }),
    });

/**
 * A heart for the shown photo, counted at once; none when it is hearted or pending already. The
 * count shown before the heart stays as the floor, so a refusal never shows less than was seen.
 */
export const requestHeart = (hearts: Hearts, shown: DeckPhoto): Option.Option<Hearts> => {
    const heart = Option.getOrElse(heartOf(hearts, shown.key), () => unheard);

    return shown.hearted || heart.pending !== null
        ? Option.none()
        : Option.some(
              withHeart(hearts, shown.key, {
                  ...heart,
                  pending: shown.likes,
                  likes: Math.max(heart.likes, shown.likes),
              }),
          );
};

/** A count the server reported for the photo. */
export const countHeart = (hearts: Hearts, key: CatPhotoKey, likes: number): Hearts => {
    const heart = Option.getOrElse(heartOf(hearts, key), () => unheard);

    return withHeart(hearts, key, { ...heart, likes: Math.max(heart.likes, likes) });
};

/** The pending heart the server stored, with the count to announce; none without one. */
export const confirmHeart = (
    hearts: Hearts,
    key: CatPhotoKey,
    stored: number,
): Option.Option<readonly [Hearts, number]> =>
    Option.flatMap(heartOf(hearts, key), (heart) => {
        if (heart.pending === null) return Option.none();

        const likes = Math.max(heart.likes, stored);

        return Option.some([
            withHeart(hearts, key, { pending: null, hearted: true, likes }),
            likes,
        ] as const);
    });

/**
 * The pending heart the server refused or never stored; none without one. `observed` is the
 * stored count when a read-back proved the heart absent.
 */
export const dropHeart = (
    hearts: Hearts,
    key: CatPhotoKey,
    observed: Option.Option<number>,
): Option.Option<Hearts> =>
    Option.flatMap(heartOf(hearts, key), (heart) =>
        heart.pending === null
            ? Option.none()
            : Option.some(
                  withHeart(hearts, key, {
                      pending: null,
                      hearted: false,
                      likes: Math.max(
                          heart.likes,
                          Option.getOrElse(observed, () => 0),
                      ),
                  }),
              ),
    );

/** Whether the server holds the visitor's heart pending an answer. */
export const isPending = (hearts: Hearts, key: CatPhotoKey) =>
    Option.exists(heartOf(hearts, key), (heart) => heart.pending !== null);

/** The words the deck and the photo page announce once a heart is stored. */
export const heartedAnnouncement = (likes: number) =>
    `Hearted. ${likes} ${likes === 1 ? "heart" : "hearts"} so far.`;
