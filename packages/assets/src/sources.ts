/**
 * Build-time discovery of the images under `images/`. Runs under Node only —
 * applications import the generated manifest and `src/urls.ts` instead.
 *
 * Every file becomes one asset whose manifest path is its path relative to
 * `images/` (so directories are the key prefixes) and whose object key embeds a
 * content hash, which makes uploads immutable and re-uploads idempotent.
 */
import { imageSize } from "image-size";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { ASSET_CONTENT_TYPES, ASSET_SOURCE_DIRECTORY, type AssetEntry } from "./config.ts";

export class AssetError extends Schema.TaggedError<AssetError, { readonly brand: unique symbol }>()(
    "AssetError",
    { message: Schema.String },
) {}

export interface CollectedAsset extends AssetEntry {
    /** Absolute path of the source file on disk. */
    readonly file: string;
}

/** One image to collect: its path relative to `images/` and its file on disk. */
type SourceImage = Pick<CollectedAsset, "path" | "file">;

/**
 * `brand/logo.png` -> `brand/logo.a1b2c3d4.png`. The digest is over the file
 * bytes, so the key is stable across machines and changes only when the image
 * changes — which is what makes the objects immutably cacheable.
 */
export const hashedKey = Effect.fn("Assets.hashedKey")(function* (path: string, data: Uint8Array) {
    const digest = yield* Digest.Digest;
    const hex = yield* digest.digestHex(Digest.sha256, data);
    const dot = path.lastIndexOf(".");

    return `${path.slice(0, dot)}.${hex.slice(0, 16)}${path.slice(dot)}`;
});

/**
 * Every regular file under `images/`, sorted by path so the generated manifest
 * and the upload order are deterministic.
 *
 * Paths with a dot-prefixed segment are skipped, and `lstat` keeps symlinks out:
 * an image must be committed bytes, not a link to a file outside the package.
 */
const listImageFiles = Effect.fn("Assets.listImageFiles")(function* (sourceDirectory: string) {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    const entries = yield* fs
        .readDirectory(sourceDirectory, { recursive: true })
        .pipe(Effect.mapError((error) => new AssetError({ message: error.message })));

    const candidates = entries
        .map((entry) => entry.split(paths.sep).join("/"))
        .filter((path) => !path.split("/").some((segment) => segment.startsWith(".")))
        .toSorted()
        .map((path): SourceImage => ({ path, file: paths.join(sourceDirectory, path) }));

    return yield* Effect.filter(candidates, (image) =>
        fs.lstat(image.file).pipe(
            Effect.map((info) => info.type === "File"),
            Effect.mapError((error) => new AssetError({ message: error.message })),
        ),
    );
});

const collectAsset = Effect.fn("Assets.collectAsset")(function* ({ path, file }: SourceImage) {
    const fs = yield* FileSystem.FileSystem;
    const extension = path.slice(path.lastIndexOf(".")).toLowerCase();

    if (!Object.hasOwn(ASSET_CONTENT_TYPES, extension)) {
        return yield* new AssetError({
            message: `Unsupported asset images/${path}: accepted extensions are ${Object.keys(
                ASSET_CONTENT_TYPES,
            ).join(", ")}`,
        });
    }

    // SAFETY: the own-key check above narrows extension to a declared key.
    const contentType = ASSET_CONTENT_TYPES[extension as keyof typeof ASSET_CONTENT_TYPES];

    const data = yield* fs
        .readFile(file)
        .pipe(Effect.mapError((error) => new AssetError({ message: error.message })));

    const { width, height, orientation } = yield* Effect.try({
        try: () => imageSize(data),
        catch: (cause) =>
            new AssetError({
                message: Predicate.isError(cause) ? cause.message : String(cause),
            }),
    });

    if (!(width > 0 && height > 0)) {
        return yield* new AssetError({
            message: `Image images/${path} must have positive intrinsic dimensions.`,
        });
    }

    // EXIF orientations 5-8 rotate a quarter turn, so the displayed image is
    // the stored one transposed.
    const transposed = orientation !== undefined && orientation >= 5 && orientation <= 8;

    return {
        path,
        key: yield* hashedKey(path, data),
        file,
        contentType,
        width: transposed ? height : width,
        height: transposed ? width : height,
        bytes: data.byteLength,
    } satisfies CollectedAsset;
});

/** Every image under `images/`, in path order. */
export const collectAssets = Effect.gen(function* () {
    const paths = yield* Path.Path;
    const sourceDirectory = paths.join(import.meta.dirname, "..", ASSET_SOURCE_DIRECTORY);
    const images = yield* listImageFiles(sourceDirectory);

    return yield* Effect.forEach(images, (image) => collectAsset(image));
});
