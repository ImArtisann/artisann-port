import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class HttpRequestFailure extends Schema.TaggedError<
    HttpRequestFailure,
    { readonly brand: unique symbol }
>()("HttpRequestFailure", {
    status: Schema.Int,
    code: Schema.Literals(["InvalidBody", "BodyTooLarge", "BodyTimeout", "InvalidRequest"]),
}) {}

/** A request-body cap in bytes; each route declares its own. */
export const BodyByteLimit = Schema.Int.check(Schema.isGreaterThan(0)).pipe(
    Schema.brand("Presence.BodyByteLimit"),
);

export type BodyByteLimit = typeof BodyByteLimit.Type;

/** Longest wait for the next chunk; a stalled client fails fast however large its body. */
const BODY_IDLE_TIMEOUT = Duration.seconds(5);

/** Slowest sustained rate a body may arrive at; sets the total deadline per route maximum. */
const MIN_BODY_BYTES_PER_SECOND = 256 * 1024;

/** First allocation when the client sends no usable `content-length`. */
const UNKNOWN_LENGTH_INITIAL_BYTES = 64 * 1024;

/** `body`, or a copy of its filled prefix sized for `next` bytes: doubling, capped at `maximum`. */
const ensureCapacity = (body: Uint8Array, size: number, next: number, maximum: number) => {
    if (next <= body.byteLength) return body;
    const grown = new Uint8Array(Math.min(maximum, Math.max(next, body.byteLength * 2)));

    grown.set(body.subarray(0, size));

    return grown;
};

const drain = (
    reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">,
    maximum: number,
    body: Uint8Array,
    size: number,
): Effect.Effect<Uint8Array, HttpRequestFailure> =>
    Effect.tryPromise({
        try: () => reader.read(),
        catch: () => new HttpRequestFailure({ status: 400, code: "InvalidBody" }),
    }).pipe(
        Effect.timeoutOrElse({
            duration: BODY_IDLE_TIMEOUT,
            orElse: () => Effect.fail(new HttpRequestFailure({ status: 408, code: "BodyTimeout" })),
        }),
        Effect.flatMap((chunk) => {
            if (chunk.done) return Effect.succeed(body.subarray(0, size));
            const next = size + chunk.value.byteLength;

            if (next > maximum) {
                return Effect.fail(new HttpRequestFailure({ status: 413, code: "BodyTooLarge" }));
            }

            const target = ensureCapacity(body, size, next, maximum);

            target.set(chunk.value, size);

            return drain(reader, maximum, target, next);
        }),
    );

/**
 * Read at most `maximum` bytes into one buffer. A declared length sizes that
 * buffer up front, so a photo upload holds a single copy instead of its chunks
 * plus their concatenation; the actual byte count still decides the limit.
 */
export const readRequestBody = Effect.fn("Portfolio.readRequestBody")(function* (
    request: Request,
    maximum: BodyByteLimit,
) {
    const stream = request.body;

    if (stream === null) return new Uint8Array();
    const header = request.headers.get("content-length");
    const declared = header !== null && /^\d{1,15}$/u.test(header) ? Number(header) : null;

    if (declared !== null && declared > maximum) {
        return yield* new HttpRequestFailure({ status: 413, code: "BodyTooLarge" });
    }

    const deadline = Duration.sum(
        BODY_IDLE_TIMEOUT,
        Duration.seconds(maximum / MIN_BODY_BYTES_PER_SECOND),
    );

    return yield* Effect.acquireUseRelease(
        Effect.sync(() => stream.getReader()),
        (reader) =>
            drain(
                reader,
                maximum,
                new Uint8Array(Math.min(maximum, declared ?? UNKNOWN_LENGTH_INITIAL_BYTES)),
                0,
            ).pipe(
                Effect.timeoutOrElse({
                    duration: deadline,
                    orElse: () =>
                        Effect.fail(new HttpRequestFailure({ status: 408, code: "BodyTimeout" })),
                }),
            ),
        // Stops an unfinished upload; cancelling a drained or errored stream has nothing to report.
        (reader) => Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore),
    );
});

export const readJsonRequest = <A, I>(
    request: Request,
    schema: Schema.Codec<A, I>,
    maximum: BodyByteLimit,
) =>
    Effect.gen(function* () {
        const bytes = yield* readRequestBody(request, maximum);

        const text = yield* Effect.try({
            try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            catch: () => new HttpRequestFailure({ status: 400, code: "InvalidBody" }),
        });

        return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
            Effect.tapError((error) =>
                Effect.logWarning("Portfolio.readJsonRequest failed", error._tag),
            ),
            Effect.mapError(() => new HttpRequestFailure({ status: 400, code: "InvalidBody" })),
        );
    });
