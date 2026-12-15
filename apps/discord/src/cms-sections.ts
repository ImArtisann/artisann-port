/**
 * The editable list sections (`apps`, `opensource`, `socials`, `experience`,
 * `facts`): each one is defined once, and its pickers, confirmations and
 * document changes are derived from that definition.
 */
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { UI } from "dfx";
import * as Discord from "dfx/types";
import {
    EntryId,
    MAX_APPS,
    MAX_EXPERIENCE,
    MAX_FACTS,
    MAX_OPEN_SOURCE,
    MAX_SOCIALS,
} from "@artisann-port/portfolio-domain/content";
import type {
    DeployedApp,
    OpenSourceProject,
    PersonalFact,
    WorkExperience,
    SiteContent,
    SocialLink,
} from "@artisann-port/portfolio-domain/content";
import { ContentValidationError } from "./portfolio-client.ts";
import type { ModalField } from "./modal.ts";
import { MISSING_ENTRY_MESSAGE } from "./interaction-jobs.ts";
import { cmsCustomId, type CmsAction, type EntrySection } from "./cms-custom-id.ts";
import {
    type EntryFields,
    parseAppFields,
    parseExperienceFields,
    parseFactFields,
    parseProjectFields,
    parseSocialFields,
} from "./cms-fields.ts";
import {
    ICON_LABELS,
    appModal,
    experienceModal,
    factsModal,
    openSourceModal,
    socialModal,
} from "./cms-modals.ts";

/** Select menus offer at most 25 options; every list section is capped to match. */
export const MAX_PICKER_OPTIONS = 25;

/** Select-menu labels and autocomplete names are capped at 100 characters. */
export const MAX_CHOICE_TEXT = 100;

/** One rendered ephemeral message, shared by first responses and edits. */
export interface CmsPayload {
    readonly content: string;
    readonly embeds: ReadonlyArray<Discord.RichEmbed>;
    readonly components: ReadonlyArray<Discord.ActionRowComponentForMessageRequest>;
}

export const truncate = (value: string, maximum: number): string =>
    value.length <= maximum ? value : `${value.slice(0, maximum - 1)}…`;

// === Pickers and confirmations ===============================================

/** One entry as the pickers and confirmations show it. */
export interface EntrySummary {
    readonly id: string;
    readonly label: string;
    readonly detail: string;
}

/**
 * The ephemeral picker for one section, rendered from the current document.
 * An empty section explains which command adds the first entry instead of
 * offering a zero-option select.
 */
export const entryPickerPayload = (
    section: EntrySection,
    action: "pick-edit" | "pick-remove",
    entries: ReadonlyArray<EntrySummary>,
    notice: Option.Option<string>,
): CmsPayload => {
    const meta = ENTRY_SECTIONS[section];
    const verb = action === "pick-edit" ? "edit" : "remove";
    const noticeLine = Option.match(notice, { onNone: () => "", onSome: (text) => `${text}\n` });

    if (entries.length === 0) {
        return {
            content: `${noticeLine}Nothing to ${verb} yet — use \`/${meta.command} add\`.`,
            embeds: [],
            components: [],
        };
    }

    const options: Discord.StringSelectOptionForRequest[] = entries
        .slice(0, MAX_PICKER_OPTIONS)
        .map((entry) => ({
            label: truncate(entry.label, MAX_CHOICE_TEXT),
            value: entry.id,
            description: truncate(entry.detail, MAX_CHOICE_TEXT),
        }));

    return {
        content: `${noticeLine}Pick the ${meta.singular} to ${verb}.`,
        embeds: [],
        components: [
            {
                type: 1,
                components: [
                    UI.select({
                        custom_id: cmsCustomId(section, action, Option.none()),
                        options,
                        placeholder: `Choose a ${meta.singular}`,
                    }),
                ],
            },
            UI.row([
                UI.button({
                    custom_id: cmsCustomId(section, "cancel", Option.none()),
                    label: "Cancel",
                    style: 2,
                }),
            ]),
        ],
    };
};

/** The explicit removal confirmation for one entry; no storage effect. */
export const removeConfirmationPayload = (
    section: EntrySection,
    entry: EntrySummary,
): CmsPayload => ({
    content: `Remove the ${ENTRY_SECTIONS[section].singular} **${entry.label}**?\n${entry.detail}`,
    embeds: [],
    components: [
        UI.row([
            UI.button({
                custom_id: cmsCustomId(section, "confirm", Option.some(entry.id)),
                label: "Confirm remove",
                style: 4,
            }),
            UI.button({
                custom_id: cmsCustomId(section, "cancel", Option.some(entry.id)),
                label: "Cancel",
                style: 2,
            }),
        ]),
    ],
});

// === Document changes ========================================================

/**
 * Every mutation is one of these: a pure function of the document the writer
 * just handed back, so a concurrent change can never be overwritten by a
 * document computed from an older read.
 */
export type ContentChange = (
    current: SiteContent,
) => Result.Result<SiteContent, ContentValidationError>;

/**
 * Everything one list section contributes. The pickers, confirmations,
 * submissions and changes below are written once against this shape, so a new
 * section is one more {@link ENTRY_SECTIONS} entry.
 */
interface EntrySectionDefinition<Entry extends { readonly id: string }> {
    /** The slash command that owns the section. */
    readonly command: string;
    /** How one entry is named in messages. */
    readonly singular: string;
    /** How many entries the section holds at most. */
    readonly capacity: number;
    /** The refusal for an add whose id is already taken. */
    readonly duplicate: string;
    readonly entries: (content: SiteContent) => ReadonlyArray<Entry>;
    readonly withEntries: (content: SiteContent, entries: ReadonlyArray<Entry>) => SiteContent;
    /** The add modal for `Option.none()`, the prefilled edit modal otherwise. */
    readonly modal: (entry: Option.Option<Entry>) => Discord.CreateInteractionResponseRequest;
    /** How the pickers and confirmations show one entry. */
    readonly summary: (entry: Entry) => EntrySummary;
    readonly parse: (fields: Map<string, ModalField>) => Result.Result<EntryFields<Entry>, string>;
    readonly create: (id: EntryId, fields: EntryFields<Entry>) => Entry;
    /** The owner report after a save. */
    readonly saved: (verb: SavedVerb, fields: EntryFields<Entry>) => string;
}

/** The two submissions that save an entry: a new one, or changes to an existing one. */
type EntrySave = Extract<CmsAction, "add" | "edit">;

type SavedVerb = "Added" | "Updated";

const SAVED_VERB: Readonly<Record<EntrySave, SavedVerb>> = { add: "Added", edit: "Updated" };

/** One list section's behavior, with its entry and field types closed over. */
interface EntrySectionBehavior {
    readonly command: string;
    readonly singular: string;
    readonly addModal: () => Discord.CreateInteractionResponseRequest;
    /** The prefilled edit modal for one id, or `Option.none()` when it is already gone. */
    readonly editModal: (
        content: SiteContent,
        id: EntryId,
    ) => Option.Option<Discord.CreateInteractionResponseRequest>;
    /** Every entry of the section, in document order. */
    readonly summaries: (content: SiteContent) => ReadonlyArray<EntrySummary>;
    readonly remove: (id: EntryId) => ContentChange;
    /** The change and report for one add/edit submission, or the reason it failed. */
    readonly plan: (
        save: EntrySave,
        id: EntryId,
        fields: Map<string, ModalField>,
    ) => Result.Result<{ readonly change: ContentChange; readonly success: string }, string>;
}

const entrySection = <Entry extends { readonly id: string }>(
    definition: EntrySectionDefinition<Entry>,
): EntrySectionBehavior => {
    const add =
        (id: EntryId, fields: EntryFields<Entry>): ContentChange =>
        (current) => {
            const entries = definition.entries(current);

            if (entries.length >= definition.capacity) {
                return Result.fail(
                    new ContentValidationError({
                        message: `That list already holds ${definition.capacity} entries — remove one first.`,
                    }),
                );
            }

            if (entries.some((entry) => entry.id === id))
                return Result.fail(new ContentValidationError({ message: definition.duplicate }));

            return Result.succeed(
                definition.withEntries(current, [...entries, definition.create(id, fields)]),
            );
        };

    const edit =
        (id: EntryId, fields: EntryFields<Entry>): ContentChange =>
        (current) => {
            const entries = [...definition.entries(current)];
            const index = entries.findIndex((entry) => entry.id === id);
            const entry = entries[index];

            if (entry === undefined)
                return Result.fail(new ContentValidationError({ message: MISSING_ENTRY_MESSAGE }));
            entries[index] = { ...entry, ...fields };

            return Result.succeed(definition.withEntries(current, entries));
        };

    return {
        command: definition.command,
        singular: definition.singular,
        addModal: () => definition.modal(Option.none()),
        editModal: (content, id) =>
            Option.map(
                Arr.findFirst(definition.entries(content), (entry) => entry.id === id),
                (entry) => definition.modal(Option.some(entry)),
            ),
        summaries: (content) => definition.entries(content).map(definition.summary),
        remove: (id) => (current) => {
            const entries = definition.entries(current);

            if (!entries.some((entry) => entry.id === id))
                return Result.fail(new ContentValidationError({ message: MISSING_ENTRY_MESSAGE }));

            return Result.succeed(
                definition.withEntries(
                    current,
                    entries.filter((entry) => entry.id !== id),
                ),
            );
        },
        plan: (save, id, fields) =>
            Result.map(definition.parse(fields), (parsed) => ({
                change: save === "add" ? add(id, parsed) : edit(id, parsed),
                success: definition.saved(SAVED_VERB[save], parsed),
            })),
    };
};

export const ENTRY_SECTIONS: Readonly<Record<EntrySection, EntrySectionBehavior>> = {
    apps: entrySection<DeployedApp>({
        command: "apps",
        singular: "app",
        capacity: MAX_APPS,
        duplicate: "An app with that id already exists.",
        entries: (content) => content.apps,
        withEntries: (content, apps) => ({ ...content, apps }),
        modal: appModal,
        summary: (app) => ({ id: app.id, label: app.name, detail: app.url }),
        parse: parseAppFields,
        create: (id, fields) => ({ id, ...fields }),
        saved: (verb, app) => `${verb} the app **${app.name}**.`,
    }),
    opensource: entrySection<OpenSourceProject>({
        command: "opensource",
        singular: "project",
        capacity: MAX_OPEN_SOURCE,
        duplicate: "A project with that id already exists.",
        entries: (content) => content.openSource,
        withEntries: (content, openSource) => ({ ...content, openSource }),
        modal: openSourceModal,
        summary: (project) => ({ id: project.id, label: project.name, detail: project.url }),
        parse: parseProjectFields,
        create: (id, fields) => ({ id, ...fields }),
        saved: (verb, project) => `${verb} the project **${project.name}**.`,
    }),
    socials: entrySection<SocialLink>({
        command: "socials",
        singular: "social link",
        capacity: MAX_SOCIALS,
        duplicate: "A social link with that id already exists.",
        entries: (content) => content.socials,
        withEntries: (content, socials) => ({ ...content, socials }),
        modal: socialModal,
        summary: (social) => ({
            id: social.id,
            label: social.label,
            detail: `${ICON_LABELS[social.icon]} — ${social.url}`,
        }),
        parse: parseSocialFields,
        create: (id, fields) => ({ id, ...fields }),
        saved: (verb, social) => `${verb} the social link **${social.label}**.`,
    }),
    experience: entrySection<WorkExperience>({
        command: "experience",
        singular: "experience entry",
        capacity: MAX_EXPERIENCE,
        duplicate: "An experience entry with that id already exists.",
        entries: (content) => content.experience,
        withEntries: (content, experience) => ({ ...content, experience }),
        modal: experienceModal,
        summary: (entry) => ({
            id: entry.id,
            label: entry.company,
            detail: `${entry.years} — ${entry.title}`,
        }),
        parse: parseExperienceFields,
        create: (id, fields) => ({ id, ...fields }),
        saved: (verb, experience) => `${verb} experience at **${experience.company}**.`,
    }),
    facts: entrySection<PersonalFact>({
        command: "facts",
        singular: "fact",
        capacity: MAX_FACTS,
        duplicate: "A fact with that id already exists.",
        entries: (content) => content.facts,
        withEntries: (content, facts) => ({ ...content, facts }),
        modal: factsModal,
        summary: (fact) => ({ id: fact.id, label: fact.label, detail: fact.icon }),
        parse: parseFactFields,
        create: (id, fields) => ({ id, ...fields }),
        saved: (verb, fact) => `${verb} the fact **${fact.label}**.`,
    }),
};
