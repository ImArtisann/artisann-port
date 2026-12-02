import * as Schema from "effect/Schema";

export const PhotoKey = Schema.String.check(Schema.isPattern(/^cats\/[0-9]{17,20}\.webp$/u));

export const VisitorId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u));

/**
 * A canonical UTC instant, exactly as `DateTime.formatIso` prints it. The
 * pattern accepts only real calendar dates: 30-day months stop at 30, February
 * at 28, and February 29 only in Gregorian leap years (divisible by 4, except
 * centuries not divisible by 400). Hours stop at 23 and minutes and seconds at 59.
 */
export const Timestamp = Schema.String.check(
    Schema.isPattern(
        /^(?:\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|02-(?:0[1-9]|1\d|2[0-8]))|(?:\d{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)-02-29)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/u,
        { identifier: "Cats.Timestamp" },
    ),
);
