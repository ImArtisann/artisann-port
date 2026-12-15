/**
 * Converts runtime PNG sprite exports into lossless WebP under `images/sprites/`.
 *
 *   pnpm run import:sprites <directory>   # then `pnpm run generate`
 *
 * Every `.png` below `<directory>` (relative to this package; symlinked files
 * are read through) becomes the flat `images/sprites/<file stem>.webp`,
 * overwriting an earlier import of the same stem. Two sources with one stem
 * fail the import. Canvas draws these sprites with smoothing off, so each
 * result is decoded again and must match its source: identical alpha, and
 * identical colour wherever alpha is non-zero. Fully transparent pixels may
 * change colour, which no draw shows.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import sharp from "sharp";
import { ASSET_SOURCE_DIRECTORY } from "../src/config.ts";

const WEBP_OPTIONS = { lossless: true, effort: 6 } as const;

class SpriteImportError extends Schema.TaggedError<
    SpriteImportError,
    { readonly brand: unique symbol }
>()("SpriteImportError", { message: Schema.String }) {}

interface RgbaImage {
    readonly data: Uint8Array;
    readonly info: { readonly width: number; readonly height: number };
}

const fromSharp = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
        try: run,
        catch: (cause) =>
            new SpriteImportError({
                message: Predicate.isError(cause) ? cause.message : String(cause),
            }),
    });

const decodeRgba = (image: Uint8Array) =>
    fromSharp((): Promise<RgbaImage> =>
        sharp(image).ensureAlpha().raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true }),
    );

function sameVisiblePixels(expected: RgbaImage, actual: RgbaImage): boolean {
    if (expected.info.width !== actual.info.width || expected.info.height !== actual.info.height) {
        return false;
    }

    for (let offset = 0; offset < expected.data.length; offset += 4) {
        const alpha = expected.data[offset + 3];

        if (alpha !== actual.data[offset + 3]) return false;

        if (
            alpha !== 0 &&
            (expected.data[offset] !== actual.data[offset] ||
                expected.data[offset + 1] !== actual.data[offset + 1] ||
                expected.data[offset + 2] !== actual.data[offset + 2])
        ) {
            return false;
        }
    }

    return true;
}

function spritesByStem(
    paths: Path.Path,
    files: ReadonlyArray<string>,
): Effect.Effect<Map<string, string>, SpriteImportError> {
    const sprites = new Map<string, string>();

    for (const file of files.toSorted()) {
        const stem = paths.basename(file, paths.extname(file));
        const existing = Option.fromNullishOr(sprites.get(stem));

        if (Option.isSome(existing)) {
            return Effect.fail(
                new SpriteImportError({
                    message: `Sprite stem ${stem} is exported twice: ${existing.value} and ${file}`,
                }),
            );
        }

        sprites.set(stem, file);
    }

    return Effect.succeed(sprites);
}

/** Sprite sources by output stem, in path order; a repeated stem fails. */
const listSprites = Effect.fn("Assets.listSprites")(function* (directory: string) {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    const entries = yield* fs
        .readDirectory(directory, { recursive: true })
        .pipe(Effect.mapError((error) => new SpriteImportError({ message: error.message })));

    const candidates = entries
        .map((entry) => paths.join(directory, entry))
        .filter(
            (file) =>
                paths.extname(file).toLowerCase() === ".png" &&
                !paths
                    .relative(directory, file)
                    .split(paths.sep)
                    .some((segment) => segment.startsWith(".")),
        );

    const files = yield* Effect.filter(candidates, (file) =>
        fs.stat(file).pipe(
            Effect.map((info) => info.type === "File"),
            Effect.mapError((error) => new SpriteImportError({ message: error.message })),
        ),
    );

    return yield* spritesByStem(paths, files);
});

const importSprite = Effect.fn("Assets.importSprite")(function* (source: string, output: string) {
    const fs = yield* FileSystem.FileSystem;

    const png = yield* fs
        .readFile(source)
        .pipe(Effect.mapError((error) => new SpriteImportError({ message: error.message })));

    const webp = yield* fromSharp(() => sharp(png).webp(WEBP_OPTIONS).toBuffer());
    const expected = yield* decodeRgba(png);
    const actual = yield* decodeRgba(webp);

    if (!sameVisiblePixels(expected, actual)) {
        return yield* new SpriteImportError({
            message: `Lossless WebP of ${source} does not reproduce its visible pixels.`,
        });
    }

    yield* fs
        .writeFile(output, webp)
        .pipe(Effect.mapError((error) => new SpriteImportError({ message: error.message })));

    return { pngBytes: png.byteLength, webpBytes: webp.byteLength };
});

const importSprites = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const argument = Option.fromNullishOr(process.argv[2]);

    if (Option.isNone(argument)) {
        return yield* new SpriteImportError({
            message: "Usage: pnpm run import:sprites <directory of PNG sprite exports>",
        });
    }

    const sprites = yield* listSprites(paths.resolve(argument.value));

    const outputDirectory = paths.join(
        import.meta.dirname,
        "..",
        ASSET_SOURCE_DIRECTORY,
        "sprites",
    );

    yield* fs
        .makeDirectory(outputDirectory, { recursive: true })
        .pipe(Effect.mapError((error) => new SpriteImportError({ message: error.message })));

    const results = yield* Effect.forEach(sprites, ([stem, source]) =>
        importSprite(source, paths.join(outputDirectory, `${stem}.webp`)),
    );

    const pngBytes = results.reduce((total, result) => total + result.pngBytes, 0);
    const webpBytes = results.reduce((total, result) => total + result.webpBytes, 0);

    yield* Console.log(
        `imported ${results.length} sprite(s) into images/sprites: ` +
            `${pngBytes} PNG bytes -> ${webpBytes} WebP bytes; run \`pnpm run generate\` next`,
    );
});

NodeRuntime.runMain(importSprites.pipe(Effect.provide(NodeServices.layer)));
