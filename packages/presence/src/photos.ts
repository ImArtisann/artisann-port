/**
 * The photo gallery contract: managed R2 keys under `life/` and `cats/`, the
 * browser-safe schemas the website renders, and the narrow native-binding read
 * adapter used by the Worker's `photos.list` RPC.
 *
 * R2 is authoritative. There is no KV photo index and no sidecar manifest: a
 * page is one native `list` call, filtered to managed keys. URL normalization
 * follows the existing none-on-invalid pattern — untrusted input becomes
 * `Option.none()` for the caller to translate into a validation response,
 * never an exception and never a storage access.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { HttpsUrl, IsoTimestamp } from "@artisann-port/portfolio-domain/content";

/** The two public photo collections. */
export const PhotoTag = Schema.Literals(["life", "cats"]);

export type PhotoTag = typeof PhotoTag.Type;

/** Every tag literal, for pickers that must offer the full set. */
export const PHOTO_TAGS: readonly PhotoTag[] = ["life", "cats"];

/** A photo is named after its uploading Discord interaction: a 17–20 digit snowflake. */
export const PhotoId = Schema.String.check(Schema.isPattern(/^[0-9]{17,20}$/u)).pipe(
    Schema.brand("Presence.PhotoId"),
);

export type PhotoId = typeof PhotoId.Type;

/** Managed photo key: one collection prefix plus the uploading interaction id. */
const MANAGED_PHOTO_KEY_PATTERN = /^(life|cats)\/[0-9]{17,20}\.webp$/u;

/** The R2 key of one managed photo. */
export const PhotoKey = Schema.String.check(Schema.isPattern(MANAGED_PHOTO_KEY_PATTERN)).pipe(
    Schema.brand("Presence.PhotoKey"),
);

export type PhotoKey = typeof PhotoKey.Type;

const decodePhotoKey = Schema.decodeUnknownOption(PhotoKey);

/** The configured assets host: a bare hostname that public photo URLs are built on. */
const AssetsHost = Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isTrimmed(),
    Schema.makeFilter<string>((host) =>
        Option.exists(
            Option.liftThrowable(() => new URL(`https://${host}`))(),
            Schema.is(
                Schema.Struct({
                    hostname: Schema.Literal(host),
                    pathname: Schema.Literal("/"),
                    port: Schema.Literal(""),
                }),
            ),
        ),
    ),
).pipe(Schema.brand("Presence.AssetsHost"));

type AssetsHost = typeof AssetsHost.Type;

const decodeAssetsHost = Schema.decodeUnknownOption(AssetsHost);

/**
 * The managed R2 key of one uploaded photo. Callers decode the interaction id
 * as a `PhotoId` first, so a raw arbitrary R2 prefix is never accepted.
 */
export function photoKey(tag: PhotoTag, id: PhotoId): PhotoKey {
    return PhotoKey.make(`${tag}/${id}.webp`);
}

/**
 * The public URL of one managed photo, or `Option.none()` when the key or the
 * configured host is invalid. URLs are always generated from the configured
 * assets host, never copied from untrusted object metadata.
 */
export function photoUrl(key: string, host: string): Option.Option<HttpsUrl> {
    return Option.zipWith(
        decodePhotoKey(key),
        decodeAssetsHost(host),
        (photoKey, assetsHost) => `https://${assetsHost}/${photoKey}`,
    );
}

export const Photo = Schema.Struct({
    key: Schema.String.check(Schema.isPattern(MANAGED_PHOTO_KEY_PATTERN)),
    url: HttpsUrl,
    /** When the object was uploaded, serialized as an ISO timestamp. */
    uploadedAt: IsoTimestamp,
    /** The listed object version; deletion sends it as `If-Match`. */
    etag: Schema.NonEmptyString,
});

export type Photo = typeof Photo.Type;

/** A continuation cursor a caller may pass back for the next page. */
export const PhotoListCursor = Schema.String.check(Schema.isMaxLength(4096));

export type PhotoListCursor = typeof PhotoListCursor.Type;

export const PhotoPage = Schema.Struct({
    tag: PhotoTag,
    photos: Schema.Array(Photo),
    /** The cursor to pass back for the next page, or `null` at the end. */
    nextCursor: Schema.NullOr(Schema.String),
});

export type PhotoPage = typeof PhotoPage.Type;

/** One native R2 object, as far as this adapter looks at it. */
export interface PhotosR2Object {
    readonly key: string;
    readonly uploaded: Date;
    readonly etag: string;
}

/**
 * One native `list` result. Discriminated like Cloudflare's own `R2Objects`:
 * a truncated page carries the continuation cursor. Declared structurally —
 * no `@cloudflare/workers-types` dependency — so any object with this shape
 * satisfies the binding.
 */
export type PhotosR2Page =
    | { readonly objects: readonly PhotosR2Object[]; readonly truncated: false }
    | {
          readonly objects: readonly PhotosR2Object[];
          readonly truncated: true;
          readonly cursor?: string;
      };

/** The subset of an R2 bucket binding the gallery read uses. */
export interface PhotosR2Binding {
    list(options: { prefix: string; cursor?: string; limit: number }): Promise<PhotosR2Page>;
}

const PhotosR2Objects = Schema.Array(
    Schema.Struct({
        key: Schema.String,
        uploaded: Schema.Date,
        etag: Schema.String,
    }),
);

/**
 * One native page, decoded to the continuation the gallery hands back: a truncated page
 * must carry a non-empty cursor, and a complete one ends the traversal.
 */
const PhotosR2PageBoundary = Schema.Union([
    // Native R2 includes `cursor: undefined` on a completed listing.
    Schema.Struct({
        objects: PhotosR2Objects,
        truncated: Schema.Literal(false),
        cursor: Schema.optional(Schema.String),
    }),
    Schema.Struct({
        objects: PhotosR2Objects,
        truncated: Schema.Literal(true),
        cursor: Schema.NonEmptyString,
    }),
]).pipe(
    Schema.decodeTo(
        Schema.Struct({
            objects: PhotosR2Objects,
            nextCursor: Schema.NullOr(Schema.NonEmptyString),
        }),
        SchemaTransformation.transform({
            decode: (page) => ({
                objects: page.objects,
                nextCursor: page.truncated ? page.cursor : null,
            }),
            encode: ({ objects, nextCursor }) =>
                nextCursor === null
                    ? { objects, truncated: false as const }
                    : { objects, truncated: true as const, cursor: nextCursor },
        }),
    ),
);

const decodePhotosR2Page = Schema.decodeUnknownEffect(PhotosR2PageBoundary, {
    onExcessProperty: "ignore",
});

/** R2 refused to answer, or answered in a shape the gallery cannot honor. */
export class PhotosError extends Schema.TaggedError<
    PhotosError,
    { readonly brand: unique symbol }
>()("Photos.Error", {
    operation: Schema.String,
    cause: Schema.Defect(),
}) {}

/** How many native objects one `list` call asks for. */
export const PHOTOS_PAGE_LIMIT = 100;

/** A complete traversal or a failure, never a partially successful gallery. */
export const collectPhotos = Effect.fn("Photos.collect")(function* <E, R>(
    tag: PhotoTag,
    readPage: (cursor: Option.Option<string>) => Effect.Effect<PhotoPage, E, R>,
) {
    const photos: Photo[] = [];
    const cursors = new Set<string>();

    const collectFrom = (
        cursor: Option.Option<string>,
    ): Effect.Effect<Photo[], E | PhotosError, R> =>
        Effect.gen(function* () {
            const page = yield* readPage(cursor);

            if (page.tag !== tag || page.photos.some((photo) => !photo.key.startsWith(`${tag}/`))) {
                return yield* new PhotosError({
                    operation: "photos.collect",
                    cause: "Page contains another collection",
                });
            }

            photos.push(...page.photos);

            if (page.nextCursor === null) {
                return photos.sort(
                    (a, b) =>
                        b.uploadedAt.localeCompare(a.uploadedAt) || a.key.localeCompare(b.key),
                );
            }

            if (page.nextCursor === "" || cursors.has(page.nextCursor)) {
                return yield* new PhotosError({
                    operation: "photos.collect",
                    cause: "Invalid or repeated continuation cursor",
                });
            }

            cursors.add(page.nextCursor);

            return yield* collectFrom(Option.some(page.nextCursor));
        });

    return yield* collectFrom(Option.none());
});

const decodePhoto = Schema.decodeUnknownOption(Photo);

const managedPhoto = (object: PhotosR2Object, host: AssetsHost) =>
    Effect.fromOption(
        Option.flatMap(photoUrl(object.key, host), (url) =>
            decodePhoto({
                key: object.key,
                url,
                uploadedAt: object.uploaded.toISOString(),
                etag: object.etag,
            }),
        ),
    ).pipe(
        Effect.mapError(
            () =>
                new PhotosError({
                    operation: "r2.list",
                    cause: `R2 object ${object.key} is not a usable managed photo`,
                }),
        ),
    );

/**
 * Read one gallery page: one native R2 `list` call with the exact collection
 * prefix, filtered to managed keys of that tag. The cursor is returned to the
 * caller whenever R2 says the page is truncated, including for a page whose
 * objects are all unmanaged. Callers own pagination and can decide when to
 * request the next page.
 */
export const readPhotos = Effect.fn("Photos.read")(function* (
    namespace: PhotosR2Binding,
    tag: PhotoTag,
    cursor: Option.Option<PhotoListCursor>,
    host: string,
) {
    // Reject an invalid configured host before serving any data.
    const assetsHost = yield* Effect.fromOption(decodeAssetsHost(host)).pipe(
        Effect.mapError(
            () =>
                new PhotosError({
                    operation: "r2.list",
                    cause: `Configured assets host is invalid: ${host}`,
                }),
        ),
    );

    const listOptions: Parameters<PhotosR2Binding["list"]>[0] = {
        prefix: `${tag}/`,
        limit: PHOTOS_PAGE_LIMIT,
    };

    if (Option.isSome(cursor)) listOptions.cursor = cursor.value;

    const page = yield* Effect.tryPromise({
        try: () => namespace.list(listOptions),
        catch: (cause) => new PhotosError({ operation: "r2.list", cause }),
    }).pipe(
        Effect.flatMap(decodePhotosR2Page),
        Effect.mapError((cause) => new PhotosError({ operation: "r2.list", cause })),
    );

    const isCollectionKey = Schema.is(
        PhotoKey.check(Schema.isPattern(new RegExp(`^${tag}/`, "u"))),
    );

    const photos = yield* Effect.forEach(
        page.objects.filter((object) => isCollectionKey(object.key)),
        (object) => managedPhoto(object, assetsHost),
    );

    return { tag, photos, nextCursor: page.nextCursor } satisfies PhotoPage;
});
