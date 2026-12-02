/**
 * The CMS modals: one prefilled form per section, built from shared text and
 * select label components.
 */
import * as Option from "effect/Option";
import * as Discord from "dfx/types";
import {
    FactIcon,
    FACT_ICONS,
    SocialIcon,
    SOCIAL_ICONS,
    formatUseLines,
} from "@artisann-port/portfolio-domain/content";
import type {
    DeployedApp,
    OpenSourceProject,
    PersonalRecords,
    PersonalFact,
    WorkExperience,
    SocialLink,
    Uses,
} from "@artisann-port/portfolio-domain/content";
import { cmsCustomId, type EntrySection } from "./cms-custom-id.ts";

const modalResponse = (
    customId: string,
    title: string,
    components: ReadonlyArray<Discord.LabelComponentForModalRequest>,
): Discord.CreateInteractionResponseRequest => ({
    type: Discord.InteractionCallbackTypes.MODAL,
    data: { custom_id: customId, title, components },
});

// === Modal components ========================================================

/** Short single-line text input; Discord style 1. */
const SHORT = 1;

/** Multi-line text input; Discord style 2. */
const PARAGRAPH = 2;

/** Discord receives an absent label description as `description: null`. */
const textLabel = (
    label: string,
    description: Option.Option<string>,
    field: string,
    style: 1 | 2,
    maxLength: number,
    value: string,
): Discord.LabelComponentForModalRequest => ({
    type: 18,
    label,
    description: Option.getOrNull(description),
    component: {
        type: 4,
        custom_id: field,
        style,
        required: true,
        max_length: maxLength,
        value,
    },
});

const selectLabel = (
    label: string,
    description: Option.Option<string>,
    field: string,
    options: ReadonlyArray<Discord.StringSelectOptionForRequest>,
): Discord.LabelComponentForModalRequest => ({
    type: 18,
    label,
    description: Option.getOrNull(description),
    component: {
        type: 3,
        custom_id: field,
        required: true,
        min_values: 1,
        max_values: 1,
        options,
    },
});

/** A modal field's prefilled value: the entry's text when editing, empty when adding. */
const prefill = <A>(entry: Option.Option<A>, read: (entry: A) => string): string =>
    Option.match(entry, { onNone: () => "", onSome: read });

/** Human-readable names for the icon selects; the stored value is the literal. */
export const ICON_LABELS = {
    github: "GitHub",
    x: "X / Twitter",
    bluesky: "Bluesky",
    youtube: "YouTube",
    twitch: "Twitch",
    instagram: "Instagram",
    discord: "Discord",
    mail: "Email",
    link: "Generic link",
    birthday: "Birthday",
    cats: "Cats",
    music: "Music",
    fitness: "Fitness",
} satisfies Record<SocialIcon | FactIcon, string>;

// === Modals ==================================================================

/** `/records`: the three current values, prefilled and replaced as a set. */
export const recordsModal = (records: PersonalRecords): Discord.CreateInteractionResponseRequest =>
    modalResponse(cmsCustomId("records", "edit", Option.none()), "Personal records", [
        textLabel("Bench", Option.none(), "bench", SHORT, 8, String(records.bench)),
        textLabel("Squat", Option.none(), "squat", SHORT, 8, String(records.squat)),
        textLabel("Deadlift", Option.none(), "deadlift", SHORT, 8, String(records.deadlift)),
    ]);

const USE_LINES_HINT = Option.some("One item per line.");

/** `/uses`: all three lists as editable text, replaced as a set on submit. */
export const usesModal = (uses: Uses): Discord.CreateInteractionResponseRequest =>
    modalResponse(cmsCustomId("uses", "edit", Option.none()), "What I use", [
        textLabel(
            "Software",
            USE_LINES_HINT,
            "software",
            PARAGRAPH,
            4000,
            formatUseLines(uses.software),
        ),
        textLabel(
            "Hardware",
            USE_LINES_HINT,
            "hardware",
            PARAGRAPH,
            4000,
            formatUseLines(uses.hardware),
        ),
        textLabel(
            "Languages",
            USE_LINES_HINT,
            "languages",
            PARAGRAPH,
            4000,
            formatUseLines(uses.languages),
        ),
    ]);

/** The custom id of an entry modal: `add` without an entry, `edit:<id>` with one. */
const entryModalId = (
    section: EntrySection,
    entry: Option.Option<{ readonly id: string }>,
): string =>
    cmsCustomId(
        section,
        Option.isSome(entry) ? "edit" : "add",
        Option.map(entry, (current) => current.id),
    );

/** The deployed-app modal; `Option.none()` opens the add form. */
export const appModal = (
    app: Option.Option<DeployedApp>,
): Discord.CreateInteractionResponseRequest =>
    modalResponse(entryModalId("apps", app), Option.isSome(app) ? "Edit an app" : "Add an app", [
        textLabel(
            "Name",
            Option.none(),
            "name",
            SHORT,
            60,
            prefill(app, (current) => current.name),
        ),
        textLabel(
            "Description",
            Option.none(),
            "description",
            PARAGRAPH,
            200,
            prefill(app, (current) => current.description),
        ),
        textLabel(
            "URL",
            Option.some("An https:// link, no port or credentials"),
            "url",
            SHORT,
            200,
            prefill(app, (current) => current.url),
        ),
        textLabel(
            "OG image hosts",
            Option.some("Optional public image hostnames, one per line; blank clears approvals"),
            "ogImageHosts",
            PARAGRAPH,
            2048,
            prefill(app, (current) => current.ogImageHosts.join("\n")),
        ),
    ]);

/** The open-source project modal; `Option.none()` opens the add form. */
export const openSourceModal = (
    project: Option.Option<OpenSourceProject>,
): Discord.CreateInteractionResponseRequest =>
    modalResponse(
        entryModalId("opensource", project),
        Option.isSome(project) ? "Edit a project" : "Add a project",
        [
            textLabel(
                "Name",
                Option.none(),
                "name",
                SHORT,
                60,
                prefill(project, (current) => current.name),
            ),
            textLabel(
                "URL",
                Option.some("An https:// link, no port or credentials"),
                "url",
                SHORT,
                200,
                prefill(project, (current) => current.url),
            ),
            textLabel(
                "Description",
                Option.none(),
                "description",
                PARAGRAPH,
                120,
                prefill(project, (current) => current.description),
            ),
        ],
    );

/** The social-link modal; `Option.none()` opens the add form. */
export const socialModal = (
    social: Option.Option<SocialLink>,
): Discord.CreateInteractionResponseRequest =>
    modalResponse(
        entryModalId("socials", social),
        Option.isSome(social) ? "Edit a social link" : "Add a social link",
        [
            textLabel(
                "Label",
                Option.none(),
                "label",
                SHORT,
                40,
                prefill(social, (current) => current.label),
            ),
            textLabel(
                "URL",
                Option.some("An https:// or mailto: link"),
                "url",
                SHORT,
                200,
                prefill(social, (current) => current.url),
            ),
            selectLabel(
                "Icon",
                Option.some("Shown next to the link on the site"),
                "icon",
                SOCIAL_ICONS.map((icon) => ({
                    label: ICON_LABELS[icon],
                    value: icon,
                    default: Option.exists(social, (current) => current.icon === icon),
                })),
            ),
        ],
    );

export const experienceModal = (
    entry: Option.Option<WorkExperience>,
): Discord.CreateInteractionResponseRequest =>
    modalResponse(
        entryModalId("experience", entry),
        Option.isSome(entry) ? "Edit experience" : "Add experience",
        [
            textLabel(
                "Company",
                Option.none(),
                "company",
                SHORT,
                60,
                prefill(entry, (current) => current.company),
            ),
            textLabel(
                "Years",
                Option.none(),
                "years",
                SHORT,
                40,
                prefill(entry, (current) => current.years),
            ),
            textLabel(
                "Title",
                Option.none(),
                "title",
                SHORT,
                80,
                prefill(entry, (current) => current.title),
            ),
        ],
    );

export const factsModal = (
    entry: Option.Option<PersonalFact>,
): Discord.CreateInteractionResponseRequest =>
    modalResponse(entryModalId("facts", entry), Option.isSome(entry) ? "Edit fact" : "Add fact", [
        selectLabel(
            "Icon",
            Option.some("Shown next to the fact on the site"),
            "icon",
            FACT_ICONS.map((icon) => ({
                label: ICON_LABELS[icon],
                value: icon,
                default: Option.exists(entry, (current) => current.icon === icon),
            })),
        ),
        textLabel(
            "Label",
            Option.none(),
            "label",
            SHORT,
            80,
            prefill(entry, (current) => current.label),
        ),
    ]);
