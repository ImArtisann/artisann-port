import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
    NoteSubmissionAccepted,
    NOTE_BODY_BYTES_MAX,
    TURNSTILE_ACTION,
    decodeNoteSubmission,
    discordWebhookExecutionUrl,
    noteReviewMessage,
    parseDiscordWebhookUrl,
    type NoteSubmissionInput,
    type ParsedWebhookUrl,
} from "./notes.ts";
import type { NoteSubmission } from "./notes.ts";
import { NoteSubmissionError } from "./api-errors.ts";

export interface NotesRateLimitBinding {
    limit(options: { key: string }): Promise<Schema.Json>;
}

/** Native Worker fields used to construct the notes domain capabilities. */
export interface NotesWorkerEnv {
    /** Secret: application-owned webhook execution URL for the review channel. */
    readonly DISCORD_NOTES_WEBHOOK_URL: string;
    /** Secret: Turnstile server-side key. */
    readonly TURNSTILE_SECRET_KEY: string;
    /** The private review channel the webhook must land in. */
    readonly DISCORD_NOTES_CHANNEL_ID: string;
    /** The only website origin allowed to submit (localhost dev allowed too). */
    readonly WEBSITE_ORIGIN: string;
    /** Edge rate limiter; absent or failing means the route is unavailable. */
    readonly NOTES_RATE_LIMIT: NotesRateLimitBinding;
}

export interface NotesRateLimitService {
    readonly binding: NotesRateLimitBinding;
}

export class NotesRateLimit extends Context.Service<NotesRateLimit, NotesRateLimitService>()(
    "@artisann-port/presence/NotesRateLimit",
) {}

export interface NotesConfigService {
    readonly discordNotesWebhookUrl: Redacted.Redacted<string>;
    readonly turnstileSecretKey: Redacted.Redacted<string>;
    readonly discordNotesChannelId: string;
    readonly websiteOrigin: string;
}

export class NotesConfig extends Context.Service<NotesConfig, NotesConfigService>()(
    "@artisann-port/presence/NotesConfig",
) {}

export interface NotesSubmissionContext {
    readonly origin: Option.Option<string>;
    readonly ip: Option.Option<string>;
}

/** A request `Origin` header this deployment accepts note submissions from. */
export const AcceptedOrigin = Schema.String.pipe(Schema.brand("Presence.AcceptedOrigin"));

export type AcceptedOrigin = typeof AcceptedOrigin.Type;

export interface NotesServiceContract {
    /** The request origin, when this deployment accepts notes from it. */
    readonly acceptedOrigin: (origin: Option.Option<string>) => Option.Option<AcceptedOrigin>;
    readonly submit: (
        raw: NoteSubmissionInput,
        context: NotesSubmissionContext,
    ) => Effect.Effect<NoteSubmissionAccepted, NoteSubmissionError>;
}

const TurnstileMetadata = Schema.Struct({
    result_with_testing_key: Schema.optionalKey(Schema.Boolean),
});

const TurnstileResponse = Schema.Struct({
    success: Schema.Boolean,
    hostname: Schema.optionalKey(Schema.String),
    action: Schema.optionalKey(Schema.String),
    metadata: Schema.optionalKey(TurnstileMetadata),
});

/** Siteverify's answer for one token: only an `accepted` token may submit a note. */
const TurnstileVerdict = Schema.Literals(["accepted", "rejected"]);

type TurnstileVerdict = typeof TurnstileVerdict.Type;

const ExecutedMessage = Schema.Struct({
    id: Schema.String.check(Schema.isPattern(/^[0-9]{17,20}$/u)),
    channel_id: Schema.String.check(Schema.isPattern(/^[0-9]{17,20}$/u)),
});

/** A usable `cf-connecting-ip` value: non-blank, already trimmed, at most 64 characters. */
const decodeClientIp = Schema.decodeUnknownOption(
    Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(64)),
);

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const DUMMY_SECRET_KEY = "1x0000000000000000000000000000000AA";

const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

interface TurnstileRequestBody {
    readonly secret: string;
    readonly response: string;
    readonly remoteip?: string;
}

function turnstileRequestBody(
    secret: string,
    token: string,
    remoteIp: Option.Option<string>,
): TurnstileRequestBody {
    return Option.match(remoteIp, {
        onNone: () => ({ secret, response: token }),
        onSome: (remoteip) => ({ secret, response: token, remoteip }),
    });
}

const LOCAL_ORIGIN_PATTERN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/u;

function isLocalOrigin(origin: string): boolean {
    try {
        const parsed = new URL(origin);

        return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    } catch {
        return false;
    }
}

const RateLimitResult = Schema.Struct({ success: Schema.Boolean });

const decodeRateLimitResult = Schema.decodeUnknownEffect(RateLimitResult, {
    onExcessProperty: "ignore",
});

export class NotesService extends Context.Service<NotesService, NotesServiceContract>()(
    "@artisann-port/presence/NotesService",
    {
        make: Effect.gen(function* () {
            const config = yield* NotesConfig;
            const limiter = yield* NotesRateLimit;
            // Only a 2xx response reaches a body decoder.
            const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
            const webhook = parseDiscordWebhookUrl(Redacted.value(config.discordNotesWebhookUrl));

            // A localhost request origin, and the Turnstile dummy token, are only
            // meaningful when this deployment is itself configured for local development.
            const localDeployment = isLocalOrigin(config.websiteOrigin);

            const WebsiteOrigin = Schema.Literal(config.websiteOrigin);

            const decodeAcceptedOrigin = Schema.decodeUnknownOption(
                localDeployment
                    ? Schema.Union([
                          WebsiteOrigin,
                          Schema.String.check(Schema.isPattern(LOCAL_ORIGIN_PATTERN)),
                      ])
                    : WebsiteOrigin,
            );

            const acceptedOrigin = (origin: Option.Option<string>) =>
                Option.flatMap(origin, (value) =>
                    Option.map(decodeAcceptedOrigin(value), (accepted) =>
                        AcceptedOrigin.make(accepted),
                    ),
                );

            const rateLimitKey = (
                ip: Option.Option<string>,
                origin: AcceptedOrigin,
            ): Option.Option<string> =>
                Option.flatMap(ip, (value) => decodeClientIp(value)).pipe(
                    Option.map((address) => `note:${address}`),
                    Option.orElse(() =>
                        localDeployment && LOCAL_ORIGIN_PATTERN.test(origin)
                            ? Option.some("note:local-dev")
                            : Option.none(),
                    ),
                );

            const verifyTurnstile = Effect.fn("Notes.verifyTurnstile")(function* (
                submission: NoteSubmission,
                origin: AcceptedOrigin,
                remoteIp: Option.Option<string>,
            ) {
                const hostname = yield* Effect.try({
                    try: () => new URL(origin).hostname,
                    catch: () => "bad-website-origin" as const,
                });

                // Development-only shortcut, gated on this deployment's own configuration:
                // a caller cannot reach it by claiming a localhost Origin in production.
                const dummy = localDeployment && submission.turnstileToken === DUMMY_TOKEN;

                const secret = dummy ? DUMMY_SECRET_KEY : Redacted.value(config.turnstileSecretKey);

                const response = yield* client
                    .post(SITEVERIFY_URL, {
                        acceptJson: true,
                        body: HttpBody.jsonUnsafe(
                            turnstileRequestBody(secret, submission.turnstileToken, remoteIp),
                        ),
                    })
                    .pipe(Effect.mapError((error) => `siteverify-${error.reason._tag}` as const));

                const result = yield* HttpClientResponse.schemaBodyJson(TurnstileResponse, {
                    onExcessProperty: "ignore",
                })(response).pipe(Effect.mapError(() => "siteverify-shape" as const));

                const testingKeyAccepted =
                    dummy && result.success && result.metadata?.result_with_testing_key === true;

                const tokenAccepted =
                    result.success &&
                    result.hostname === hostname &&
                    result.action === TURNSTILE_ACTION;

                return testingKeyAccepted || tokenAccepted
                    ? ("accepted" satisfies TurnstileVerdict)
                    : ("rejected" satisfies TurnstileVerdict);
            });

            const deliverReviewMessage = Effect.fn("Notes.deliverReview")(function* (
                note: NoteSubmission,
                target: ParsedWebhookUrl,
            ) {
                const payload = yield* noteReviewMessage({
                    v: 1,
                    id: note.id,
                    name: note.name,
                    body: note.body,
                    submittedAt: DateTime.formatIso(yield* DateTime.now),
                    state: "pending",
                }).pipe(Effect.mapError(() => "note-shape" as const));

                const response = yield* client
                    .post(discordWebhookExecutionUrl(target), {
                        acceptJson: true,
                        urlParams: { wait: "true", with_components: "true" },
                        body: HttpBody.jsonUnsafe(payload),
                    })
                    .pipe(Effect.mapError((error) => `webhook-${error.reason._tag}` as const));

                const message = yield* HttpClientResponse.schemaBodyJson(ExecutedMessage, {
                    onExcessProperty: "ignore",
                })(response).pipe(Effect.mapError(() => "webhook-shape" as const));

                if (message.channel_id !== config.discordNotesChannelId)
                    return yield* Effect.fail("webhook-channel" as const);

                return message.id;
            });

            const submit = Effect.fn("Notes.submit")(function* (
                raw: NoteSubmissionInput,
                context: NotesSubmissionContext,
            ) {
                const origin = acceptedOrigin(context.origin);

                if (Option.isNone(origin)) {
                    return yield* new NoteSubmissionError({ reason: "forbidden" });
                }

                const rawBytes = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
                    raw,
                ).pipe(
                    Effect.map((document) => new TextEncoder().encode(document).byteLength),
                    Effect.tapError((error) =>
                        Effect.logWarning("Notes.submit failed", error._tag),
                    ),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "invalid" })),
                );

                if (rawBytes > NOTE_BODY_BYTES_MAX) {
                    return yield* new NoteSubmissionError({ reason: "invalid" });
                }

                const submission = yield* decodeNoteSubmission(raw).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("Notes.submit failed", error._tag),
                    ),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "invalid" })),
                );

                const key = rateLimitKey(context.ip, origin.value);

                if (Option.isNone(key)) {
                    return yield* new NoteSubmissionError({ reason: "forbidden" });
                }

                const limited = yield* Effect.tryPromise({
                    try: () => limiter.binding.limit({ key: key.value }),
                    catch: () => new NoteSubmissionError({ reason: "unavailable" }),
                }).pipe(
                    Effect.flatMap(decodeRateLimitResult),
                    Effect.tapError((error) =>
                        Effect.logWarning("Notes.submit failed", error._tag),
                    ),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "unavailable" })),
                );

                if (!limited.success) {
                    return yield* new NoteSubmissionError({ reason: "throttled" });
                }

                const verified = yield* verifyTurnstile(submission, origin.value, context.ip).pipe(
                    Effect.timeoutOrElse({
                        duration: "10 seconds",
                        orElse: () => Effect.fail("siteverify-timeout" as const),
                    }),
                    Effect.tapError((reason) => Effect.logWarning("Notes.submit failed", reason)),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "unavailable" })),
                );

                if (verified === "rejected") {
                    return yield* new NoteSubmissionError({ reason: "forbidden" });
                }

                const target = yield* webhook.pipe(
                    Effect.tapError((error) => Effect.logError("Notes.submit failed", error._tag)),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "unavailable" })),
                );

                yield* deliverReviewMessage(submission, target).pipe(
                    Effect.timeoutOrElse({
                        duration: "15 seconds",
                        orElse: () => Effect.fail("webhook-timeout" as const),
                    }),
                    Effect.tapError((reason) => Effect.logWarning("Notes.submit failed", reason)),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "unavailable" })),
                );

                return { status: "pending", id: submission.id } satisfies NoteSubmissionAccepted;
            });

            return { acceptedOrigin, submit };
        }),
    },
) {
    static readonly layer = Layer.effect(this, this.make);
}

export const NotesLive: Layer.Layer<
    NotesService,
    never,
    NotesConfig | NotesRateLimit | HttpClient.HttpClient
> = NotesService.layer;
