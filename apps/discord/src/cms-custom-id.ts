/**
 * The CMS custom-id grammar, `cms:<section>:<action>[:<id>]`, validated in
 * full on every interaction before anything else runs.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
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

/** A validated custom id: `id` is `Option.none()` for section-wide actions. */
const ParsedCmsCustomId = Schema.Struct({
    section: CmsSection,
    action: CmsAction,
    id: Schema.Option(EntryId),
});

export type ParsedCmsCustomId = typeof ParsedCmsCustomId.Type;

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

const SectionCustomId = Schema.TemplateLiteralParser(["cms:", CmsSection, ":", CmsAction]);

const EntryCustomId = Schema.TemplateLiteralParser([
    "cms:",
    CmsSection,
    ":",
    CmsAction,
    ":",
    EntryId,
]);

/**
 * `cms:<section>:<action>` for a whole section, or `cms:<section>:<action>:<id>`
 * for one entry, within Discord's 100-character custom-id limit. Decoding checks
 * the prefix, section, action and id shape; a failure means the caller answers
 * with a validation response and touches no storage.
 */
export const CmsCustomId = Schema.String.check(Schema.isMaxLength(100)).pipe(
    Schema.decodeTo(Schema.Union([SectionCustomId, EntryCustomId])),
    Schema.decodeTo(
        ParsedCmsCustomId,
        SchemaTransformation.transform({
            decode: (parts): ParsedCmsCustomId => ({
                section: parts[1],
                action: parts[3],
                id: parts.length === 6 ? Option.some(parts[5]) : Option.none(),
            }),
            encode: ({ section, action, id }) =>
                Option.match(id, {
                    onNone: (): typeof SectionCustomId.Type => ["cms:", section, ":", action],
                    onSome: (entryId): typeof EntryCustomId.Type => [
                        "cms:",
                        section,
                        ":",
                        action,
                        ":",
                        entryId,
                    ],
                }),
        }),
    ),
);
