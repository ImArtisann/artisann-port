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
import { HttpsUrl, IsoTimestamp } from "@artisann-port/portfolio-domain/content";

/** The two public photo collections. */
export const PhotoTag = Schema.Literals(["life", "cats"]);

export type PhotoTag = typeof PhotoTag.Type;

/** Every tag literal, for pickers that must offer the full set. */
export const PHOTO_TAGS: readonly PhotoTag[] = ["life", "cats"];

/** A photo is named after its uploading Discord interaction: a 17–20 digit snowflake. */
const decodePhotoId = Schema.decodeUnknownOption(
    Schema.String.check(Schema.isPattern(/^[0-9]{17,20}$/u)),
);

/** Managed photo key: one collection prefix plus the uploading interaction id. */
const MANAGED_PHOTO_KEY_PATTERN = /^(life|cats)\/[0-9]{17,20}\.webp$/u;

/**
 * The managed R2 key of one uploaded photo, or `Option.none()` when either
 * part is invalid. Command callers translate `Option.none()` into a validation
 * response without touching storage; a raw arbitrary R2 prefix is never
 * accepted.
 */
export function photoKey(tag: PhotoTag, id: string): Option.Option<string> {
    return Option.map(decodePhotoId(id), (photoId) => `${tag}/${photoId}.webp`);
}

function isHttpsHost(host: string): boolean {
    if (host === "" || host !== host.trim()) return false;
    let parsed: URL;

    try {
        parsed = new URL(`https://${host}`);
    } catch {
        return false;
    }

    return parsed.hostname === host && parsed.pathname === "/" && parsed.port === "";
}

/**
 * The public URL of one managed photo, or `Option.none()` when the key or the
 * configured host is invalid. URLs are always generated from the configured
 * assets host, never copied from untrusted object metadata.
 */
export function photoUrl(key: string, host: string): Option.Option<string> {
    if (!MANAGED_PHOTO_KEY_PATTERN.test(key) || !isHttpsHost(host)) return Option.none();

    return Option.some(`https://${host}/${key}`);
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

const PhotosR2PageBoundary = Schema.Struct({
    objects: Schema.Array(
        Schema.Struct({
            key: Schema.String,
            uploaded: Schema.Date,
            etag: Schema.String,
        }),
    ),
    truncated: Schema.Boolean,
    // Native R2 includes `cursor: undefined` on a completed listing.
    cursor: Schema.optional(Schema.String),
});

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

const managedPhoto = (object: PhotosR2Object, host: string) => {
    const url = photoUrl(object.key, host);

    if (Option.isNone(url) || object.etag === "") {
        return Effect.fail(
            new PhotosError({
                operation: "r2.list",
                cause: `R2 object ${object.key} is not a usable managed photo`,
            }),
        );
    }

    return Effect.succeed<Photo>({
        key: object.key,
        url: url.value,
        uploadedAt: object.uploaded.toISOString(),
        etag: object.etag,
    });
};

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
    cursor: Option.Option<string>,
    host: string,
) {
    // Reject an invalid configured host before serving any data.
    if (Option.isNone(photoUrl(`${tag}/${"0".repeat(17)}.webp`, host))) {
        return yield* new PhotosError({
            operation: "r2.list",
            cause: `Configured assets host is invalid: ${host}`,
        });
    }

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

    const photos = yield* Effect.forEach(
        page.objects.filter(
            (object) =>
                object.key.startsWith(`${tag}/`) && MANAGED_PHOTO_KEY_PATTERN.test(object.key),
        ),
        (object) => managedPhoto(object, host),
    );

    if (page.truncated && (page.cursor === undefined || page.cursor === "")) {
        return yield* new PhotosError({
            operation: "r2.list",
            cause: "R2 reported a truncated page without a continuation cursor",
        });
    }

    return {
        tag,
        photos,
        nextCursor: page.truncated ? (page.cursor ?? null) : null,
    } satisfies PhotoPage;
});
