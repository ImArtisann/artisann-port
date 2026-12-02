/**
 * The CMS custom-id grammar, `cms:<section>:<action>[:<id>]`, validated in
 * full on every interaction before anything else runs.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { EntryId } from "@artisann-port/portfolio-domain/content";

/** The list sections that share the add / pick-then-edit / pick-then-remove shape. */
const EntrySection = Schema.Literals(["apps", "opensource", "socials", "experience", "facts"]);

export type EntrySection = typeof EntrySection.Type;

/** Every content area addressable from a custom id. */
const CmsSection = Schema.Union([Schema.Literals(["records", "uses"]), EntrySection]);

export type CmsSection = typeof CmsSection.Type;

/** Every action a `cms:` custom id may carry. */
const CmsAction = Schema.Literals([
    "add",
    "edit",
    "pick-edit",
    "pick-remove",
    "remove",
    "confirm",
    "cancel",
    "pick",
]);

export type CmsAction = typeof CmsAction.Type;

export interface ParsedCmsCustomId {
    readonly section: CmsSection;
    readonly action: CmsAction;
    /** The entry id, or `Option.none()` for section-wide actions. */
    readonly id: Option.Option<EntryId>;
}

/** Build a custom id; `id` is omitted from the grammar when absent. */
export const cmsCustomId = (
    section: CmsSection,
    action: CmsAction,
    id: Option.Option<string>,
): string =>
    Option.match(id, {
        onNone: () => `cms:${section}:${action}`,
        onSome: (entryId) => `cms:${section}:${action}:${entryId}`,
    });

/**
 * `cms:<section>:<action>` for a whole section, or `cms:<section>:<action>:<id>`
 * for one entry.
 */
const CmsCustomId = Schema.Union([
    Schema.TemplateLiteralParser(["cms:", CmsSection, ":", CmsAction]),
    Schema.TemplateLiteralParser(["cms:", CmsSection, ":", CmsAction, ":", EntryId]),
]);

/**
 * Validate a custom id completely — prefix, section, action, id shape and
 * Discord's 100-character limit. `Option.none()` means the caller answers with
 * a validation response and touches no storage.
 */
export const parseCmsCustomId = (customId: string): Option.Option<ParsedCmsCustomId> => {
    if (customId.length > 100) return Option.none();

    return Option.map(
        Schema.decodeUnknownOption(CmsCustomId)(customId),
        (parts): ParsedCmsCustomId => ({
            section: parts[1],
            action: parts[3],
            id: parts.length === 6 ? Option.some(parts[5]) : Option.none(),
        }),
    );
};
