/**
 * Site-content editing: the modals, pickers, confirmations and queued
 * mutations behind `/records`, `/uses`, `/apps`, `/opensource`, `/socials`,
 * `/experience`, and `/facts`.
 *
 * Three rules shape every flow here:
 *
 * 1. **Nothing is written from a stale read.** A read only decides what to
 *    show; every mutation is expressed as a change function that the content
 *    client applies to the document it just read
 *    from the authoritative writer. An entry that disappeared in between
 *    fails the change instead of being resurrected by a whole-document
 *    overwrite.
 * 2. **Only storage work is deferred.** Validation, grammar checks and
 *    authorization answer immediately (type 4/7/9 responses) and touch no
 *    storage; anything that writes ACKs first and runs as a
 *    {@link queueReportedJob} job that reports by editing the original response.
 * 3. **Uncertainty is never treated as success.** Unclear writer failures are
 *    reported without pretending a document mutation committed.
 */ import * as Arr from "effect/Array";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { DiscordREST } from "dfx";
import type { DiscordRestService } from "dfx/DiscordREST";
import {
    Interaction,
    MessageComponentData,
    ModalSubmitData,
    focusedOptionValue,
} from "dfx/Interactions/index";
import * as Discord from "dfx/types";
import { EntryId } from "@artisann-port/portfolio-domain/content";
import type { PersonalRecords, Uses } from "@artisann-port/portfolio-domain/content";
import { BotConfig } from "./config.ts";
import { ContentValidationError } from "./portfolio-client.ts";
import { BotContentClient } from "./content-client.ts";
import type { BotContentClientService } from "./content-client.ts";
import type { BotStorageError } from "./portfolio-client.ts";
import type { ModalField } from "./modal.ts";
import { modalFields } from "./modal.ts";
import {
    MISSING_ENTRY_MESSAGE,
    PRIVATE_BOT_MESSAGE,
    deferredComponentAck,
    deferredEphemeralAck,
    ephemeralResponse,
    isOwnerInteraction,
    queueReportedJob,
    type PendingInteractionJob,
} from "./interaction-jobs.ts";
import {
    type CmsSection,
    type EntrySection,
    type ParsedCmsCustomId,
    CmsCustomId,
} from "./cms-custom-id.ts";
import { requiredRecord, requiredUseLines } from "./cms-fields.ts";
import { recordsModal, usesModal } from "./cms-modals.ts";
import {
    ENTRY_SECTIONS,
    MAX_CHOICE_TEXT,
    MAX_PICKER_OPTIONS,
    type CmsPayload,
    type ContentChange,
    entryPickerPayload,
    removeConfirmationPayload,
    truncate,
} from "./cms-sections.ts";

/** The document could not be read; the interaction ends without a write. */
const CONTENT_UNAVAILABLE = "Could not read the site content right now — try again in a moment.";

/** Answer for a custom id that does not match this module's grammar. */
const unknownAction = () => Effect.succeed(ephemeralResponse("That content action is not valid."));

const updateMessage = (payload: CmsPayload): Discord.CreateInteractionResponseRequest => ({
    type: Discord.InteractionCallbackTypes.UPDATE_MESSAGE,
    data: {
        content: payload.content,
        embeds: payload.embeds,
        components: payload.components,
        allowed_mentions: { parse: [] },
    },
});

// === Job plumbing ============================================================

/** Replaces the original response's message with one standalone job report. */
type Report = (content: string) => ReturnType<DiscordRestService["updateOriginalWebhookMessage"]>;

/**
 * Report job outcomes for one interaction by replacing the original
 * response's message: the report always stands alone, so the picker's embeds
 * and controls go away.
 */
const reportOn = (interaction: Discord.APIInteraction) =>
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
const applyChange = (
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
const queueChange = (interaction: Discord.APIInteraction, change: ContentChange, success: string) =>
    Effect.gen(function* () {
        const storage = yield* BotContentClient;
        const report = yield* reportOn(interaction);
        yield* queueReportedJob(interaction, applyChange(storage, report, change, success));
    });

/** The current document, or the ephemeral answer explaining it is unreadable. */
const readContentOrAnswer = (storage: BotContentClientService) =>
    Effect.gen(function* () {
        const content = yield* Effect.result(storage.loadContent);

        if (Result.isFailure(content)) {
            yield* logStorageFailure("loadContent", content.failure);

            return null;
        }

        return content.success;
    });

// === Slash-command flows =====================================================

/** `/records`: open the records modal prefilled with the stored values. */
export const recordsFlow = Effect.fn("Cms.recordsFlow")(function* (
    interaction: Discord.APIInteraction,
) {
    const config = yield* BotConfig;

    if (!isOwnerInteraction(interaction, config)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const storage = yield* BotContentClient;
    const content = yield* readContentOrAnswer(storage);

    if (content === null) return ephemeralResponse(CONTENT_UNAVAILABLE);

    return recordsModal(content.records);
});

/** `/uses`: open the three-list modal prefilled with `formatUseLines`. */
export const usesFlow = Effect.fn("Cms.usesFlow")(function* (interaction: Discord.APIInteraction) {
    const config = yield* BotConfig;

    if (!isOwnerInteraction(interaction, config)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const storage = yield* BotContentClient;
    const content = yield* readContentOrAnswer(storage);

    if (content === null) return ephemeralResponse(CONTENT_UNAVAILABLE);

    return usesModal(content.uses);
});

/**
 * `/apps|/opensource|/socials add|edit|remove`: the add modal, or the
 * ephemeral picker rendered from the current document.
 */
export const cmsEntryFlow = Effect.fn("Cms.entryFlow")(function* (
    interaction: Discord.APIInteraction,
    section: EntrySection,
    action: "add" | "edit" | "remove",
) {
    const config = yield* BotConfig;

    if (!isOwnerInteraction(interaction, config)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const behavior = ENTRY_SECTIONS[section];

    if (action === "add") return behavior.addModal();
    const storage = yield* BotContentClient;
    const content = yield* readContentOrAnswer(storage);

    if (content === null) return ephemeralResponse(CONTENT_UNAVAILABLE);
    const pick = action === "edit" ? "pick-edit" : "pick-remove";

    const picker = entryPickerPayload(section, pick, behavior.summaries(content), Option.none());

    return {
        type: Discord.InteractionCallbackTypes.CHANNEL_MESSAGE_WITH_SOURCE,
        data: {
            content: picker.content,
            embeds: picker.embeds,
            components: picker.components,
            flags: Discord.MessageFlags.Ephemeral,
            allowed_mentions: { parse: [] },
        },
    } satisfies Discord.CreateInteractionResponseRequest;
});

// === Section dispatch ========================================================

/**
 * What one validated `cms:` custom id asks for, decided once from its action
 * and optional id. Each handler matches only the intents it accepts; every
 * other intent answers as an unknown action.
 */
type CmsIntent = Data.TaggedEnum<{
    Cancel: {};
    /** Show the chosen entry's edit modal or removal confirmation. */
    Pick: { readonly action: "pick-edit" | "pick-remove" };
    /** Remove the confirmed entry. */
    Confirm: { readonly id: EntryId };
    AddEntry: {};
    EditEntry: { readonly id: EntryId };
    /** Replace a whole section (`records`, `uses`) from its modal. */
    EditSection: {};
    Unknown: {};
}>;

const CmsIntent = Data.taggedEnum<CmsIntent>();

const intentOf = (parsed: ParsedCmsCustomId): CmsIntent => {
    switch (parsed.action) {
        case "cancel":
            return CmsIntent.Cancel();
        case "pick-edit":
        case "pick-remove":
            return CmsIntent.Pick({ action: parsed.action });
        case "confirm":
            return Option.match(parsed.id, {
                onNone: () => CmsIntent.Unknown(),
                onSome: (id) => CmsIntent.Confirm({ id }),
            });
        case "add":
            return Option.isNone(parsed.id) ? CmsIntent.AddEntry() : CmsIntent.Unknown();
        case "edit":
            return Option.match(parsed.id, {
                onNone: () => CmsIntent.EditSection(),
                onSome: (id) => CmsIntent.EditEntry({ id }),
            });
        default:
            return CmsIntent.Unknown();
    }
};

/** One component or modal answer, with the services every handler below runs with. */
type CmsAnswer = Effect.Effect<
    Discord.CreateInteractionResponseRequest,
    never,
    BotConfig | BotContentClient | DiscordREST | PendingInteractionJob
>;

/** How one section answers its validated component clicks and modal submits. */
interface SectionHandlers {
    /** `chosen` is the select value; buttons carry none. */
    readonly component: (
        intent: CmsIntent,
        chosen: Option.Option<string>,
        interaction: Discord.APIInteraction,
    ) => CmsAnswer;
    readonly submit: (
        intent: CmsIntent,
        fields: Map<string, ModalField>,
        interaction: Discord.APIInteraction,
    ) => CmsAnswer;
}

/**
 * `records` and `uses` are replaced as a set from one modal: they have no
 * components, and their only valid submit is a section-wide `edit`.
 */
const wholeSection = (
    submit: (fields: Map<string, ModalField>, interaction: Discord.APIInteraction) => CmsAnswer,
): SectionHandlers => ({
    component: unknownAction,
    submit: (intent, fields, interaction) =>
        Match.value(intent).pipe(
            Match.tag("EditSection", () => submit(fields, interaction)),
            Match.orElse(unknownAction),
        ),
});

const recordsSubmission = (fields: Map<string, ModalField>, interaction: Discord.APIInteraction) =>
    Effect.gen(function* () {
        const bench = requiredRecord(fields, "bench", "Bench");

        if (Result.isFailure(bench)) return ephemeralResponse(bench.failure);
        const squat = requiredRecord(fields, "squat", "Squat");

        if (Result.isFailure(squat)) return ephemeralResponse(squat.failure);
        const deadlift = requiredRecord(fields, "deadlift", "Deadlift");

        if (Result.isFailure(deadlift)) return ephemeralResponse(deadlift.failure);

        const records: PersonalRecords = {
            bench: bench.success,
            squat: squat.success,
            deadlift: deadlift.success,
        };

        yield* queueChange(
            interaction,
            (current) => Result.succeed({ ...current, records }),
            `Saved records — bench ${records.bench}, squat ${records.squat}, deadlift ${records.deadlift}.`,
        );

        return deferredEphemeralAck;
    });

const usesSubmission = (fields: Map<string, ModalField>, interaction: Discord.APIInteraction) =>
    Effect.gen(function* () {
        const software = requiredUseLines(fields, "software", "Software");

        if (Result.isFailure(software)) return ephemeralResponse(software.failure);
        const hardware = requiredUseLines(fields, "hardware", "Hardware");

        if (Result.isFailure(hardware)) return ephemeralResponse(hardware.failure);
        const languages = requiredUseLines(fields, "languages", "Languages");

        if (Result.isFailure(languages)) return ephemeralResponse(languages.failure);

        const uses: Uses = {
            software: software.success,
            hardware: hardware.success,
            languages: languages.success,
        };

        const counts = (
            [
                [uses.software.length, "software item"],
                [uses.hardware.length, "hardware item"],
                [uses.languages.length, "language"],
            ] satisfies ReadonlyArray<readonly [number, string]>
        ).map(([count, noun]) => (count === 1 ? `1 ${noun}` : `${count} ${noun}s`));

        yield* queueChange(
            interaction,
            (current) => Result.succeed({ ...current, uses }),
            `Saved what I use — ${counts.join(", ")}.`,
        );

        return deferredEphemeralAck;
    });

/** A picker selection or a removal confirmation for one list section. */
const entryComponent =
    (section: EntrySection): SectionHandlers["component"] =>
    (intent, chosen, interaction) => {
        const behavior = ENTRY_SECTIONS[section];

        const pick = (action: "pick-edit" | "pick-remove") =>
            Effect.gen(function* () {
                const storage = yield* BotContentClient;
                const content = yield* readContentOrAnswer(storage);

                if (content === null) return ephemeralResponse(CONTENT_UNAVAILABLE);
                const entries = behavior.summaries(content);

                const entry = Option.flatMap(chosen, (id) =>
                    Arr.findFirst(entries, (candidate) => candidate.id === id),
                );

                if (Option.isNone(entry)) {
                    return updateMessage(
                        entryPickerPayload(
                            section,
                            action,
                            entries,
                            Option.some(MISSING_ENTRY_MESSAGE),
                        ),
                    );
                }

                if (action === "pick-remove") {
                    return updateMessage(removeConfirmationPayload(section, entry.value));
                }

                const modal = behavior.editModal(content, entry.value.id);

                if (Option.isNone(modal)) {
                    return updateMessage(
                        entryPickerPayload(
                            section,
                            "pick-edit",
                            entries,
                            Option.some(MISSING_ENTRY_MESSAGE),
                        ),
                    );
                }

                return modal.value;
            });

        const confirmRemoval = (id: EntryId) =>
            Effect.gen(function* () {
                const storage = yield* BotContentClient;
                const report = yield* reportOn(interaction);

                yield* queueReportedJob(
                    interaction,
                    Effect.gen(function* () {
                        const content = yield* storage.loadContent;

                        const entry = Arr.findFirst(
                            behavior.summaries(content),
                            (candidate) => candidate.id === id,
                        );

                        if (Option.isNone(entry)) {
                            yield* report(MISSING_ENTRY_MESSAGE);

                            return;
                        }

                        yield* applyChange(
                            storage,
                            report,
                            behavior.remove(id),
                            `Removed **${entry.value.label}**.`,
                        );
                    }),
                );

                return deferredComponentAck;
            });

        return Match.value(intent).pipe(
            Match.tag("Pick", ({ action }) => pick(action)),
            Match.tag("Confirm", ({ id }) => confirmRemoval(id)),
            Match.orElse(unknownAction),
        );
    };

/**
 * An add or edit modal submit for one list section. An edit names its entry in
 * the custom id; a new entry is identified by the interaction that created it.
 */
const entrySubmission =
    (section: EntrySection): SectionHandlers["submit"] =>
    (intent, fields, interaction) => {
        const plan = (action: "add" | "edit", id: EntryId) =>
            Effect.gen(function* () {
                const planned = ENTRY_SECTIONS[section].plan(action, id, fields);

                if (Result.isFailure(planned)) return ephemeralResponse(planned.failure);
                yield* queueChange(interaction, planned.success.change, planned.success.success);

                return deferredEphemeralAck;
            });

        return Match.value(intent).pipe(
            Match.tag("AddEntry", () =>
                Option.match(Schema.decodeOption(EntryId)(interaction.id), {
                    onNone: () =>
                        Effect.succeed(
                            ephemeralResponse("That interaction cannot be used as an entry id."),
                        ),
                    onSome: (id) => plan("add", id),
                }),
            ),
            Match.tag("EditEntry", ({ id }) => plan("edit", id)),
            Match.orElse(unknownAction),
        );
    };

const SECTION_HANDLERS: Readonly<Record<CmsSection, SectionHandlers>> = {
    records: wholeSection(recordsSubmission),
    uses: wholeSection(usesSubmission),
    apps: { component: entryComponent("apps"), submit: entrySubmission("apps") },
    opensource: { component: entryComponent("opensource"), submit: entrySubmission("opensource") },
    socials: { component: entryComponent("socials"), submit: entrySubmission("socials") },
    experience: { component: entryComponent("experience"), submit: entrySubmission("experience") },
    facts: { component: entryComponent("facts"), submit: entrySubmission("facts") },
};

const decodeCmsCustomId = Schema.decodeUnknownEffect(CmsCustomId);

/**
 * Every `cms:` component click: re-authorize, re-validate the whole custom id,
 * and act on the current document — never on what the message displayed.
 */
export const handleCmsComponent = Effect.gen(function* () {
    const interaction = yield* Interaction;
    const config = yield* BotConfig;

    if (!isOwnerInteraction(interaction, config)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const data = yield* MessageComponentData;
    const decoded = yield* Effect.result(decodeCmsCustomId(data.custom_id));

    if (Result.isFailure(decoded)) return yield* unknownAction();
    const parsed = decoded.success;

    const intent = intentOf(parsed);

    if (CmsIntent.$is("Cancel")(intent))
        return updateMessage({ content: "Cancelled", embeds: [], components: [] });
    // Buttons carry no values; a select always carries exactly one here.
    const chosen = "values" in data ? Option.fromUndefinedOr(data.values[0]) : Option.none();

    return yield* SECTION_HANDLERS[parsed.section].component(intent, chosen, interaction);
});

/**
 * Every `cms:` modal submit: re-authorize, validate the fields with no storage
 * access, then ACK and queue the write. Invalid input never reaches storage.
 */
export const handleCmsModal = Effect.gen(function* () {
    const interaction = yield* Interaction;
    const config = yield* BotConfig;

    if (!isOwnerInteraction(interaction, config)) return ephemeralResponse(PRIVATE_BOT_MESSAGE);
    const data = yield* ModalSubmitData;
    const decoded = yield* Effect.result(decodeCmsCustomId(data.custom_id));

    if (Result.isFailure(decoded)) return yield* unknownAction();
    const parsed = decoded.success;

    return yield* SECTION_HANDLERS[parsed.section].submit(
        intentOf(parsed),
        modalFields(data),
        interaction,
    );
});

// === Autocomplete ============================================================

/**
 * `app` autocomplete for every `/apps` subcommand: owner-only, read-only, and
 * answered directly because it never writes. A non-owner and an unreadable
 * document both get an empty choice list, never an error message.
 */
export const handleAppAutocomplete = Effect.gen(function* () {
    const interaction = yield* Interaction;
    const config = yield* BotConfig;
    const choices: Discord.ApplicationCommandOptionStringChoice[] = [];

    if (!isOwnerInteraction(interaction, config)) return choices;
    const focused = yield* focusedOptionValue;
    const storage = yield* BotContentClient;
    const content = yield* readContentOrAnswer(storage);

    if (content === null) return choices;
    const query = String(focused).trim().toLowerCase();

    for (const app of content.apps) {
        if (choices.length >= MAX_PICKER_OPTIONS) break;

        const matches =
            query === "" ||
            app.name.toLowerCase().includes(query) ||
            app.id.toLowerCase().includes(query);

        if (matches) {
            choices.push({ name: truncate(app.name, MAX_CHOICE_TEXT), value: app.id });
        }
    }

    return choices;
}).pipe(
    Effect.map((choices): Discord.CreateInteractionResponseRequest => ({
        type: Discord.InteractionCallbackTypes.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
        data: { choices },
    })),
);
