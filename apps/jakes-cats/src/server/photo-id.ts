/**
 * Photo ids for uploads that arrive through this site. The portfolio only
 * lists keys matching `(life|cats)/<17-20 digits>.webp`, so an upload must mint
 * an id in that grammar. The layout is Discord's snowflake — milliseconds since
 * Discord's epoch, shifted left 22 bits, with a random tail — so ids minted
 * here sort alongside the ones the bot mints and are 19-20 digits today.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

/** Discord's epoch (2015-01-01T00:00:00Z), the origin the bot's ids use. */
const DISCORD_EPOCH_MS = 1420070400000;

/** Bits the snowflake reserves for the timestamp-and-sequence layout. */
const SNOWFLAKE_SHIFT = 22n;

/** Random tail width; masking keeps any integer input inside it. */
const ENTROPY_BITS = 12;

const ENTROPY_MASK = (1 << ENTROPY_BITS) - 1;

/** A snowflake's random tail: any number of entropy decodes to its low 12 integer bits. */
export const SnowflakeTail = Schema.Finite.pipe(
    Schema.decode({
        decode: SchemaGetter.transform((entropy: number) => Math.trunc(entropy) & ENTROPY_MASK),
        encode: SchemaGetter.transform((tail: number) => tail),
    }),
    Schema.brand("SnowflakeTail"),
);

export type SnowflakeTail = typeof SnowflakeTail.Type;

/** The decimal snowflake minted for one upload. */
export const PhotoSnowflake = Schema.String.pipe(Schema.brand("PhotoSnowflake"));

export type PhotoSnowflake = typeof PhotoSnowflake.Type;

/**
 * The snowflake for one upload at `at` with a random `tail`. Instants before
 * Discord's epoch clamp to the epoch rather than going negative.
 */
export function syntheticPhotoId(at: DateTime.Utc, tail: SnowflakeTail): PhotoSnowflake {
    const elapsed = BigInt(Math.max(0, Math.trunc(DateTime.toEpochMillis(at) - DISCORD_EPOCH_MS)));

    return PhotoSnowflake.make(((elapsed << SNOWFLAKE_SHIFT) | BigInt(tail)).toString());
}

/** A fresh id for one upload, drawn from the live clock and Random. */
export const nextPhotoId: Effect.Effect<PhotoSnowflake> = Effect.gen(function* () {
    const at = yield* DateTime.now;
    // Random draws inside the tail's twelve bits already, so it needs no masking.
    const tail = SnowflakeTail.make(yield* Random.nextIntBetween(0, ENTROPY_MASK));

    return syntheticPhotoId(at, tail);
});
