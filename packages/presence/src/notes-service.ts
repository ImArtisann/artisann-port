import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import {
    type NoteReviewPayload,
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
const ClientIp = Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(64)).pipe(
    Schema.brand("Presence.ClientIp"),
);

type ClientIp = typeof ClientIp.Type;

const decodeClientIp = Schema.decodeUnknownOption(ClientIp);

/** The limiter bucket one submission counts against. */
const RateLimitKey = Schema.String.pipe(Schema.brand("Presence.NotesRateLimitKey"));

type RateLimitKey = typeof RateLimitKey.Type;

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

/** A loopback browser origin, accepted only by a local development deployment. */
const LoopbackOrigin = Schema.String.check(
    Schema.isPattern(/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/u),
);

const isLoopbackOrigin = Schema.is(LoopbackOrigin);

/** A configured website origin on a loopback host: the deployment is local development. */
const isLocalDevelopmentWebsite = Schema.is(
    Schema.String.check(
        Schema.makeFilter<string>((origin) =>
            Option.exists(
                Option.liftThrowable(() => new URL(origin))(),
                Schema.is(Schema.Struct({ hostname: Schema.Literals(["localhost", "127.0.0.1"]) })),
            ),
        ),
    ),
);

/**
 * Where this deployment runs. Loopback origins and the Turnstile dummy token are only
 * meaningful on `LocalDevelopment`, which a caller cannot reach by claiming a localhost
 * Origin: it is decided by the deployment's own configured website origin.
 */
type NotesDeployment = Data.TaggedEnum<{
    Hosted: {};
    LocalDevelopment: {};
}>;

const NotesDeployment = Data.taggedEnum<NotesDeployment>();

/** Which key siteverify checks a token with. */
type SiteverifyKey = Data.TaggedEnum<{
    /** Cloudflare's always-passing testing key, for the dummy token in local development. */
    Testing: {};
    Site: { readonly secret: Redacted.Redacted<string> };
}>;

const SiteverifyKey = Data.taggedEnum<SiteverifyKey>();

const isDummyToken = Schema.is(Schema.Literal(DUMMY_TOKEN));

function siteverifyKey(
    deployment: NotesDeployment,
    submission: NoteSubmission,
    secret: Redacted.Redacted<string>,
): SiteverifyKey {
    return NotesDeployment.$is("LocalDevelopment")(deployment) &&
        isDummyToken(submission.turnstileToken)
        ? SiteverifyKey.Testing()
        : SiteverifyKey.Site({ secret });
}

/** Siteverify's answer for a token Turnstile issued to `hostname` for the notes action. */
const SiteTokenAccepted = (hostname: string) =>
    Schema.Struct({
        success: Schema.Literal(true),
        hostname: Schema.Literal(hostname),
        action: Schema.Literal(TURNSTILE_ACTION),
    });

/** Siteverify's answer for the dummy token under the testing key. */
const isTestingTokenAccepted = Schema.is(
    Schema.Struct({
        success: Schema.Literal(true),
        metadata: Schema.Struct({ result_with_testing_key: Schema.Literal(true) }),
    }),
);

/**
 * The bucket one submission counts against: its client address, or one shared local
 * bucket for a loopback origin that carries none.
 */
function rateLimitKey(ip: Option.Option<ClientIp>, origin: AcceptedOrigin) {
    return Option.map(ip, (address) => RateLimitKey.make(`note:${address}`)).pipe(
        Option.orElse(() =>
            isLoopbackOrigin(origin)
                ? Option.some(RateLimitKey.make("note:local-dev"))
                : Option.none(),
        ),
    );
}

/** A submitted JSON document no larger than the note body budget, counted in UTF-8 bytes. */
const isWithinNoteBodyBudget = Schema.is(
    Schema.String.check(
        Schema.makeFilter<string>(
            (document) => new TextEncoder().encode(document).byteLength <= NOTE_BODY_BYTES_MAX,
        ),
    ),
);

/** The limiter's answer for one key, decoded from its `{ success }` reply. */
const RateLimitDecision = Schema.Struct({ success: Schema.Boolean }).pipe(
    Schema.decodeTo(
        Schema.Literals(["allowed", "throttled"]),
        SchemaTransformation.transform({
            decode: ({ success }) => (success ? "allowed" : "throttled"),
            encode: (decision) => ({ success: decision === "allowed" }),
        }),
    ),
);

const decodeRateLimitDecision = Schema.decodeUnknownEffect(RateLimitDecision, {
    onExcessProperty: "ignore",
});

const verifyTurnstile = Effect.fn("Notes.verifyTurnstile")(function* (
    client: HttpClient.HttpClient,
    key: SiteverifyKey,
    submission: NoteSubmission,
    origin: AcceptedOrigin,
    remoteIp: Option.Option<ClientIp>,
) {
    const hostname = yield* Effect.try({
        try: () => new URL(origin).hostname,
        catch: () => "bad-website-origin" as const,
    });

    const secret = SiteverifyKey.$match(key, {
        Testing: () => DUMMY_SECRET_KEY,
        Site: (site) => Redacted.value(site.secret),
    });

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

    const tokenAccepted = Schema.is(SiteTokenAccepted(hostname));

    const accepted = SiteverifyKey.$match(key, {
        Testing: () => isTestingTokenAccepted(result) || tokenAccepted(result),
        Site: () => tokenAccepted(result),
    });

    return accepted
        ? ("accepted" satisfies TurnstileVerdict)
        : ("rejected" satisfies TurnstileVerdict);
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

            const deployment = isLocalDevelopmentWebsite(config.websiteOrigin)
                ? NotesDeployment.LocalDevelopment()
                : NotesDeployment.Hosted();

            const WebsiteOrigin = Schema.Literal(config.websiteOrigin);

            const decodeAcceptedOrigin = Schema.decodeUnknownOption(
                NotesDeployment.$is("LocalDevelopment")(deployment)
                    ? Schema.Union([WebsiteOrigin, LoopbackOrigin])
                    : WebsiteOrigin,
            );

            const acceptedOrigin = (origin: Option.Option<string>) =>
                Option.flatMap(origin, (value) =>
                    Option.map(decodeAcceptedOrigin(value), (accepted) =>
                        AcceptedOrigin.make(accepted),
                    ),
                );

            const checkRateLimit = Effect.fn("Notes.checkRateLimit")(function* (key: RateLimitKey) {
                const decision = yield* Effect.tryPromise({
                    try: () => limiter.binding.limit({ key }),
                    catch: () => new NoteSubmissionError({ reason: "unavailable" }),
                }).pipe(
                    Effect.flatMap(decodeRateLimitDecision),
                    Effect.tapError((error) =>
                        Effect.logWarning("Notes.submit failed", error._tag),
                    ),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "unavailable" })),
                );

                if (decision === "throttled") {
                    return yield* new NoteSubmissionError({ reason: decision });
                }
            });

            const deliverReviewMessage = Effect.fn("Notes.deliverReview")(function* (
                note: NoteSubmission,
                target: ParsedWebhookUrl,
            ) {
                const pending: NoteReviewPayload = {
                    v: 1,
                    id: note.id,
                    name: note.name,
                    body: note.body,
                    submittedAt: DateTime.formatIso(yield* DateTime.now),
                    state: "pending",
                };

                const payload = yield* noteReviewMessage(pending).pipe(
                    Effect.mapError(() => "note-shape" as const),
                );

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

                const document = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
                    raw,
                ).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("Notes.submit failed", error._tag),
                    ),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "invalid" })),
                );

                if (!isWithinNoteBodyBudget(document)) {
                    return yield* new NoteSubmissionError({ reason: "invalid" });
                }

                const submission = yield* decodeNoteSubmission(raw).pipe(
                    Effect.tapError((error) =>
                        Effect.logWarning("Notes.submit failed", error._tag),
                    ),
                    Effect.mapError(() => new NoteSubmissionError({ reason: "invalid" })),
                );

                const clientIp = Option.flatMap(context.ip, decodeClientIp);
                const key = rateLimitKey(clientIp, origin.value);

                if (Option.isNone(key)) {
                    return yield* new NoteSubmissionError({ reason: "forbidden" });
                }

                yield* checkRateLimit(key.value);

                const verified = yield* verifyTurnstile(
                    client,
                    siteverifyKey(deployment, submission, config.turnstileSecretKey),
                    submission,
                    origin.value,
                    clientIp,
                ).pipe(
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
