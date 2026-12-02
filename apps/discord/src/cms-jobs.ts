/**
 * CMS storage jobs: reading the document for an immediate answer, and queueing
 * one change as an interaction's deferred job that reports its outcome by
 * replacing the original response. A refused change reports its user-facing
 * reason; an unclear storage failure propagates to {@link queueReportedJob}
 * so nothing claims a mutation committed.
 */
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { DiscordREST } from "dfx";
import type { DiscordRestService } from "dfx/DiscordREST";
import * as Discord from "dfx/types";
import { BotConfig } from "./config.ts";
import { ContentValidationError } from "./portfolio-client.ts";
import { BotContentClient } from "./content-client.ts";
import type { BotContentClientService } from "./content-client.ts";
import type { BotStorageError } from "./portfolio-client.ts";
import { queueReportedJob } from "./interaction-jobs.ts";
import type { ContentChange } from "./cms-sections.ts";

/** The document could not be read; the interaction ends without a write. */
export const CONTENT_UNAVAILABLE =
    "Could not read the site content right now — try again in a moment.";

/** Replaces the original response's message with one standalone job report. */
type Report = (content: string) => ReturnType<DiscordRestService["updateOriginalWebhookMessage"]>;

/**
 * Report job outcomes for one interaction by replacing the original
 * response's message: the report always stands alone, so the picker's embeds
 * and controls go away.
 */
export const reportOn = (interaction: Discord.APIInteraction) =>
    Effect.gen(function* () {
        const rest = yield* DiscordREST;
        const config = yield* BotConfig;

        const report: Report = (content) =>
            rest.updateOriginalWebhookMessage(config.clientId, interaction.token, {
                payload: {
                    content,
                    embeds: [],
                    components: [],
                    allowed_mentions: { parse: [] },
                },
            });

        return report;
    });

/**
 * Log one refused storage operation. A validation message is already
 * user-facing; a storage error contributes only its operation, reason tag and
 * upstream status — never a request object or a provider message.
 */
const logStorageFailure = (operation: string, error: BotStorageError | ContentValidationError) =>
    Effect.logWarning(
        `CMS: ${operation} refused (${
            Schema.is(ContentValidationError)(error)
                ? error.message
                : `${error.operation}/${error.reason}/${error.status ?? "no-status"}`
        })`,
    );

/**
 * Apply one change and report it. A refused change (the entry vanished, a cap
 * is full, the edited document does not validate) reports its user-facing
 * message; an unclear storage failure propagates so {@link queueReportedJob}
 * reports it without claiming anything about the document.
 */
export const applyChange = (
    storage: BotContentClientService,
    report: Report,
    change: ContentChange,
    success: string,
) =>
    Effect.gen(function* () {
        const applied = yield* Effect.result(storage.updateContent(change));

        if (Result.isFailure(applied)) {
            if (Schema.is(ContentValidationError)(applied.failure)) {
                yield* logStorageFailure("updateContent", applied.failure);
                yield* report(applied.failure.message);

                return;
            }

            return yield* applied.failure;
        }

        yield* report(success);
    });

/**
 * Queue one change as this interaction's job, after the deferred ACK. The
 * change runs against the document the writer hands back at that time.
 */
export const queueChange = (
    interaction: Discord.APIInteraction,
    change: ContentChange,
    success: string,
) =>
    Effect.gen(function* () {
        const storage = yield* BotContentClient;
        const report = yield* reportOn(interaction);
        yield* queueReportedJob(interaction, applyChange(storage, report, change, success));
    });

/** The current document, or the ephemeral answer explaining it is unreadable. */
export const readContentOrAnswer = (storage: BotContentClientService) =>
    Effect.gen(function* () {
        const content = yield* Effect.result(storage.loadContent);

        if (Result.isFailure(content)) {
            yield* logStorageFailure("loadContent", content.failure);

            return null;
        }

        return content.success;
    });
