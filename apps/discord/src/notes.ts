/**
 * Owner moderation of visitor notes through the review channel's
 * Approve/Reject buttons.
 *
 * Every decision is authorized four ways — guild, owner, configured channel
 * and application identity — before anything is read or written, and the
 * current source message is re-fetched through the application-owned webhook
 * on every click, so pending buttons survive container restarts with no
 * in-memory submission cache. The durable decision itself lives in the
 * authoritative content writer through the typed content client: a duplicate
 * or opposing click can never double-publish or resurrect a rejected id, and
 * an uncertain outcome fails closed with the review controls left usable.
 */
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { Discord, DiscordREST, Ix } from "dfx";
import type { DiscordRestService, DiscordRESTError } from "dfx/DiscordREST";
import {
    decodeNotePayload,
    noteFinalizedMessage,
    parseDiscordWebhookUrl,
    parseNoteCustomId,
    NoteSubmissionId,
    type NoteReviewPayload,
} from "@artisann-port/presence/notes";
import type { BotConfigService } from "./config.ts";
import { BotConfig, notesWebhookUrl } from "./config.ts";
import {
    BotContentClient,
    type BotContentClientService,
    type NoteApproval,
} from "./content-client.ts";
import { BotStorageError, ContentValidationError } from "./portfolio-client.ts";
import {
    PRIVATE_BOT_MESSAGE,
    deferredComponentAck,
    ephemeralResponse,
    isOwnerInteraction,
    queueJob,
} from "./interaction-jobs.ts";

/** Startup validation refused the configured notes webhook. */
export class NotesWebhookError extends Schema.TaggedError<
    NotesWebhookError,
    { readonly brand: unique symbol }
>()("Discord.NotesWebhookError", {
    /** Which configuration field failed; never the secret value. */
    field: Schema.String,
    /** Sanitized reason tag, safe to log and to show the owner. */
    reason: Schema.String,
}) {}

/** The moderation services one decision job is serialized through. */
export interface NoteModerationService {
    /** Run the effect holding the single decision permit. */
    readonly withPermit: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
}

/**
 * One moderation permit: every decision job holds it from the source-message
 * fetch through the final Discord update, so two clicks on the same review
 * message (including an Approve/Reject race) run strictly one after another.
 * The durable outcome is the writer's, not this process's.
 */
export class NoteModeration extends Context.Service<NoteModeration, NoteModerationService>()(
    "discord/NoteModeration",
) {
    static readonly make = Effect.map(Semaphore.make(1), (semaphore): NoteModerationService => ({
        withPermit: (effect) => semaphore.withPermits(1)(effect),
    }));

    static readonly layer = Layer.effect(this, this.make);
}

/** A review button's decision, as the shared `note:` custom-id grammar carries it. */
type NoteDecision = Option.Option.Value<ReturnType<typeof parseNoteCustomId>>["action"];

/** The label a settled review message is finalized with. */
type FinalizedOutcome = Parameters<typeof noteFinalizedMessage>[0];

/** Everything one decision job needs, captured before the ACK is sent. */
interface DecisionJobInput {
    readonly rest: DiscordRestService;
    /** The interaction token, for ephemeral owner followups after the ACK. */
    readonly interactionToken: string;
    readonly content: BotContentClientService;
    readonly config: BotConfigService;
    readonly webhook: { readonly id: string; readonly token: string };
    readonly action: NoteDecision;
    readonly submissionId: string;
    readonly sourceMessageId: string;
}

/** The authoritative current state of one review message, via its webhook. */
const fetchSourceMessage = (input: DecisionJobInput) =>
    input.rest.getWebhookMessage(input.webhook.id, input.webhook.token, input.sourceMessageId);

/**
 * Log a Discord REST failure by its decoded status only; the request and
 * response bodies are never logged. Anything the schema cannot read from
 * the error is a fixed tag.
 */
const DiscordRestFailure = Schema.Struct({
    response: Schema.Struct({ status: Schema.Finite }),
});

const decodeRestStatus = Schema.decodeUnknownOption(DiscordRestFailure);

const restFailureReason = (error: DiscordRESTError | Cause.Cause<unknown>): string =>
    Option.match(decodeRestStatus(error), {
        onNone: () => "rest-error",
        onSome: (decoded) => `http-${decoded.response.status}`,
    });

/** Sanitized, single-line log for one decision failure; never a cause dump. */
const logDecisionFailure = (operation: string, reason: string) =>
    Effect.logError(`Notes: ${operation} failed (${reason})`);

/**
 * Replace the review message with its finalized form: outcome text, no
 * embeds, both buttons removed. A failed edit never un-does the durable
 * outcome — the next click converges through the writer's idempotency.
 */
const finalizeMessage = (input: DecisionJobInput, outcome: FinalizedOutcome) =>
    input.rest
        .updateWebhookMessage(input.webhook.id, input.webhook.token, input.sourceMessageId, {
            payload: noteFinalizedMessage(outcome, input.submissionId),
        })
        .pipe(
            Effect.catchCause((cause) => logDecisionFailure("finalize", restFailureReason(cause))),
        );

/**
 * Tell the owner what happened after the deferred ACK: an ephemeral
 * followup webhook message, mentions disabled. The review message itself is
 * only ever changed by a settled outcome, so review controls survive every
 * failure. A failed followup is logged, never retried as a mutation.
 */
const reportOwner = (input: DecisionJobInput, content: string) =>
    input.rest
        .executeWebhook(input.config.clientId, input.interactionToken, {
            payload: {
                content,
                flags: Discord.MessageFlags.Ephemeral,
                allowed_mentions: { parse: [] },
            },
        })
        .pipe(
            Effect.catchCause((cause) =>
                logDecisionFailure("report-owner", restFailureReason(cause)),
            ),
        );

/** Owner-facing text for one writer refusal, by sanitized status class. */
const writerRefusalMessage = (
    action: NoteDecision,
    failure: BotStorageError | ContentValidationError,
): string => {
    if (Schema.is(ContentValidationError)(failure)) {
        return `Publication refused: ${failure.message}`;
    }

    if (failure.status === 422) {
        return "Publication refused: the 100-note capacity is reached or the note is invalid.";
    }

    if (failure.status === 409) {
        return "Publication conflict: this note id already exists with different content.";
    }

    return action === "approve"
        ? "Publication is being finalized; click Approve again to confirm."
        : "Rejection failed; try again.";
};

/** Publish a pending note; only an approval storage accepted finalizes the message. */
const publishApproval = (input: DecisionJobInput, payload: NoteReviewPayload) =>
    Effect.gen(function* () {
        const approval: NoteApproval = {
            id: payload.id,
            name: Option.fromNullishOr(payload.name),
            body: payload.body,
            submittedAt: payload.submittedAt,
        };

        const approved = yield* Effect.result(input.content.approveNote(approval));

        if (Result.isFailure(approved)) {
            // Publication refused (capacity, conflict) or uncertain:
            // controls remain, nothing was finalized, and a retry
            // re-consults the authoritative writer. The owner learns
            // why through an ephemeral followup.
            yield* reportOwner(input, writerRefusalMessage("approve", approved.failure));
            yield* logDecisionFailure(
                "approve",
                Schema.is(BotStorageError)(approved.failure)
                    ? `status-${approved.failure.status ?? "unknown"}`
                    : approved.failure._tag,
            );

            return;
        }

        yield* finalizeMessage(input, "approved");
    });

/** Reject a pending note; an id storage already published stays labeled approved. */
const recordRejection = (input: DecisionJobInput, payload: NoteReviewPayload) =>
    Effect.gen(function* () {
        const rejected = yield* Effect.result(input.content.rejectNote(payload.id));

        if (Result.isFailure(rejected)) {
            yield* reportOwner(input, writerRefusalMessage("reject", rejected.failure));
            // rejectNote fails only with BotStorageError, so its status is always the reason.
            yield* logDecisionFailure("reject", `status-${rejected.failure.status ?? "unknown"}`);

            return;
        }

        if (rejected.success === "already-approved") {
            // The durable decision for this id is approval: the message must
            // never display Rejected.
            yield* finalizeMessage(input, "approved");

            return;
        }

        yield* finalizeMessage(input, "rejected");
    });

/**
 * Run one decision against the freshly fetched source message. Every
 * failure mode is fail-closed: the review controls stay usable, nothing is
 * published or rejected on a guess, and no storage mutation happens unless
 * the writer accepted the durable action.
 */
const decisionJob = (input: DecisionJobInput) =>
    Effect.gen(function* () {
        const fetched = yield* Effect.result(fetchSourceMessage(input));

        if (Result.isFailure(fetched)) {
            // A 404 means the review message was deleted: there is nothing
            // to publish and nothing to mutate. Anything else is fail-closed.
            yield* logDecisionFailure("fetch", restFailureReason(fetched.failure));

            return;
        }

        const message = fetched.success;

        const identityMatches =
            message.channel_id === input.config.notesChannelId &&
            message.webhook_id === input.webhook.id &&
            message.application_id === input.config.clientId;

        if (!identityMatches) {
            yield* logDecisionFailure("identity", "source-message-mismatch");

            return;
        }

        if (message.components.length === 0) {
            // The message is already finalized (buttons removed): every
            // later click is stale, and an approved label is never relabeled
            // as malformed or rejected.
            return;
        }

        const decoded = Option.flatMap(
            Option.fromNullishOr(message.embeds[0]?.footer?.text),
            decodeNotePayload,
        );

        if (Option.isNone(decoded)) {
            // The message cannot be interpreted: fail closed by removing the
            // controls so stale clicks stop, without touching any storage.
            yield* finalizeMessage(input, "malformed");

            return;
        }

        const payload = decoded.value;

        if (payload.id !== input.submissionId) {
            // The button does not belong to this review message; the message
            // may be a valid review for another id, so it is left untouched.
            yield* logDecisionFailure("identity", "button-message-mismatch");

            return;
        }

        if (payload.state !== "pending") {
            // A durable decision already exists: the message shows it, whichever button was
            // clicked, and storage is not consulted again.
            yield* finalizeMessage(input, payload.state);

            return;
        }

        yield* input.action === "approve"
            ? publishApproval(input, payload)
            : recordRejection(input, payload);
    });

/**
 * The one component handler for both decision buttons. Denials and invalid
 * targets answer immediately and touch nothing; a valid, authorized click
 * ACKs with type 6 first — via {@link queueJob}, so a failed ACK starts no
 * job — and the decision runs only after Discord confirmed the ACK.
 */
export const noteDecisionHandler = Ix.messageComponent(
    Ix.idStartsWith("note:"),
    Effect.gen(function* () {
        const interaction = yield* Ix.Interaction;
        const data = yield* Ix.MessageComponentData;
        const config: BotConfigService = yield* BotConfig;
        const content: BotContentClientService = yield* BotContentClient;
        const rest: DiscordRestService = yield* DiscordREST;
        const moderation = yield* NoteModeration;

        const authorized =
            isOwnerInteraction(interaction, config) &&
            interaction.channel_id === config.notesChannelId &&
            interaction.application_id === config.clientId;

        if (!authorized) {
            return ephemeralResponse(PRIVATE_BOT_MESSAGE);
        }

        const parsed = Option.filter(parseNoteCustomId(data.custom_id), (candidate) =>
            isSubmissionId(candidate.id),
        );

        if (Option.isNone(parsed)) {
            return ephemeralResponse("That moderation request is not valid.");
        }

        const webhook = yield* notesWebhookUrl.pipe(
            Effect.map((url) => parseDiscordWebhookUrl(Redacted.value(url))),
            Effect.catch(() =>
                Effect.as(
                    Effect.logError("Notes: DISCORD_NOTES_WEBHOOK_URL could not be read"),
                    Option.none(),
                ),
            ),
        );

        if (Option.isNone(webhook) || interaction.message === undefined) {
            return ephemeralResponse("Moderation is not configured correctly; check the bot logs.");
        }

        const input: DecisionJobInput = {
            rest,
            interactionToken: interaction.token,
            content,
            config,
            webhook: webhook.value,
            action: parsed.value.action,
            submissionId: parsed.value.id,
            sourceMessageId: interaction.message.id,
        };

        yield* queueJob(moderation.withPermit(decisionJob(input)));

        return deferredComponentAck;
    }),
);

/** A decision id must be exactly one canonical submission id. */
const isSubmissionId = Schema.is(NoteSubmissionId);

/**
 * Startup verification of the notes webhook: it must parse, exist, be
 * application-owned by this bot, and target the configured review channel.
 * Any mismatch fails startup with a sanitized reason — no secret values.
 */
export const verifyNotesWebhook: Effect.Effect<void, NotesWebhookError, BotConfig | DiscordREST> =
    Effect.gen(function* () {
        const config: BotConfigService = yield* BotConfig;
        const rest: DiscordRestService = yield* DiscordREST;

        const webhookUrl = yield* notesWebhookUrl.pipe(
            Effect.tapError(Effect.logError),
            Effect.mapError(
                () =>
                    new NotesWebhookError({
                        field: "DISCORD_NOTES_WEBHOOK_URL",
                        reason: "missing",
                    }),
            ),
        );

        const parsedWebhook = parseDiscordWebhookUrl(Redacted.value(webhookUrl));

        if (Option.isNone(parsedWebhook)) {
            return yield* new NotesWebhookError({
                field: "DISCORD_NOTES_WEBHOOK_URL",
                reason: "unparseable",
            });
        }

        const webhook = parsedWebhook.value;

        if (webhook.id !== config.notesWebhookId) {
            return yield* new NotesWebhookError({
                field: "DISCORD_NOTES_WEBHOOK_ID",
                reason: "url-id-mismatch",
            });
        }

        const fetched = yield* Effect.result(rest.getWebhookByToken(webhook.id, webhook.token));

        if (Result.isFailure(fetched)) {
            return yield* new NotesWebhookError({
                field: "DISCORD_NOTES_WEBHOOK_URL",
                reason: "unreachable",
            });
        }

        const webhookResponse = fetched.success;

        const applicationOwned =
            webhookResponse.type === 1 &&
            "application_id" in webhookResponse &&
            webhookResponse.application_id === config.clientId;

        if (!applicationOwned) {
            return yield* new NotesWebhookError({
                field: "DISCORD_NOTES_WEBHOOK_URL",
                reason: "not-application-owned",
            });
        }

        if (webhookResponse.channel_id !== config.notesChannelId) {
            return yield* new NotesWebhookError({
                field: "DISCORD_NOTES_CHANNEL_ID",
                reason: "channel-mismatch",
            });
        }

        if (!("guild_id" in webhookResponse) || webhookResponse.guild_id !== config.serverId) {
            return yield* new NotesWebhookError({
                field: "DISCORD_SERVER_ID",
                reason: "guild-mismatch",
            });
        }
    });
