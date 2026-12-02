/**
 * CMS modal field parsing: every submitted value is trimmed, length-checked
 * and decoded into the content model, or refused with an owner-facing reason
 * before any storage access.
 */
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
    FactIcon,
    HttpsUrl,
    LinkUrl,
    MAX_USE_ITEMS,
    RecordValue,
    SocialIcon,
    parseUseLines,
} from "@artisann-port/portfolio-domain/content";
import { parseOgImageHosts } from "@artisann-port/portfolio-domain/project-hosts";
import type {
    DeployedApp,
    OpenSourceProject,
    PersonalFact,
    WorkExperience,
    SocialLink,
    UseItem,
} from "@artisann-port/portfolio-domain/content";
import type { ModalField } from "./modal.ts";
import { selectValues, textField } from "./modal.ts";

/** One trimmed, non-empty, length-checked text field, or the reason it failed. */
const requiredText = (
    fields: Map<string, ModalField>,
    field: string,
    label: string,
    maximum: number,
): Result.Result<string, string> => {
    const raw = textField(fields, field);

    if (Option.isNone(raw)) return Result.fail(`${label} is missing.`);
    const trimmed = raw.value.trim();

    if (trimmed === "") return Result.fail(`${label} cannot be empty.`);

    if (trimmed.length > maximum) {
        return Result.fail(`${label} must be ${maximum} characters or fewer.`);
    }

    return Result.succeed(trimmed);
};

/** One required link field decoded by `schema`; `accepted` names the forms it allows. */
const requiredUrl = (
    fields: Map<string, ModalField>,
    field: string,
    label: string,
    schema: Schema.Codec<string>,
    accepted: string,
): Result.Result<string, string> => {
    const text = requiredText(fields, field, label, 200);

    if (Result.isFailure(text)) return text;

    return Option.match(Schema.decodeOption(schema)(text.success), {
        onNone: () => Result.fail(`${label} must be ${accepted}.`),
        onSome: Result.succeed,
    });
};

/** The modal's `icon` select decoded by `schema`, or `refusal` when no valid icon was picked. */
const requiredIcon = <Icon extends string>(
    fields: Map<string, ModalField>,
    schema: Schema.Codec<Icon>,
    refusal: string,
): Result.Result<Icon, string> =>
    Option.match(Schema.decodeUnknownOption(schema)(selectValues(fields, "icon")[0]), {
        onNone: () => Result.fail(refusal),
        onSome: Result.succeed,
    });

export const requiredRecord = (
    fields: Map<string, ModalField>,
    field: string,
    label: string,
): Result.Result<number, string> => {
    const raw = textField(fields, field);

    if (Option.isNone(raw)) return Result.fail(`${label} is missing.`);
    const decoded = Schema.decodeOption(RecordValue)(Number(raw.value.trim()));

    if (Option.isNone(decoded)) {
        return Result.fail(`${label} must be a number greater than 0 and at most 10000.`);
    }

    return Result.succeed(decoded.value);
};

export const requiredUseLines = (
    fields: Map<string, ModalField>,
    field: string,
    label: string,
): Result.Result<ReadonlyArray<UseItem>, string> => {
    const raw = textField(fields, field);

    if (Option.isNone(raw)) return Result.fail(`${label} is missing.`);
    const items = parseUseLines(raw.value);

    if (Option.isNone(items)) {
        return Result.fail(
            `${label} needs 1 to ${MAX_USE_ITEMS} lines, each 60 characters or fewer.`,
        );
    }

    return Result.succeed(items.value);
};

/**
 * The validated fields of one entry modal submission: the entry without its
 * id, which comes from the custom id or the interaction that adds it.
 */
export type EntryFields<Entry> = Omit<Entry, "id">;

export const parseAppFields = (
    fields: Map<string, ModalField>,
): Result.Result<EntryFields<DeployedApp>, string> => {
    const name = requiredText(fields, "name", "Name", 60);

    if (Result.isFailure(name)) return Result.fail(name.failure);
    const description = requiredText(fields, "description", "Description", 200);

    if (Result.isFailure(description)) return Result.fail(description.failure);

    const url = requiredUrl(
        fields,
        "url",
        "URL",
        HttpsUrl,
        "an https:// link with no port or credentials",
    );

    if (Result.isFailure(url)) return Result.fail(url.failure);
    const rawHosts = Option.getOrElse(textField(fields, "ogImageHosts"), () => "");
    const ogImageHosts = parseOgImageHosts(rawHosts);

    if (Option.isNone(ogImageHosts)) {
        return Result.fail("OG image hosts must be public DNS hostnames, one per line.");
    }

    return Result.succeed({
        name: name.success,
        description: description.success,
        url: url.success,
        ogImageHosts: ogImageHosts.value,
    });
};

export const parseExperienceFields = (
    fields: Map<string, ModalField>,
): Result.Result<EntryFields<WorkExperience>, string> => {
    const company = requiredText(fields, "company", "Company", 60);

    if (Result.isFailure(company)) return Result.fail(company.failure);
    const years = requiredText(fields, "years", "Years", 40);

    if (Result.isFailure(years)) return Result.fail(years.failure);
    const title = requiredText(fields, "title", "Title", 80);

    if (Result.isFailure(title)) return Result.fail(title.failure);

    return Result.succeed({ company: company.success, years: years.success, title: title.success });
};

export const parseFactFields = (
    fields: Map<string, ModalField>,
): Result.Result<EntryFields<PersonalFact>, string> => {
    const icon = requiredIcon(fields, FactIcon, "Pick an icon for the fact.");

    if (Result.isFailure(icon)) return Result.fail(icon.failure);
    const label = requiredText(fields, "label", "Label", 80);

    if (Result.isFailure(label)) return Result.fail(label.failure);

    return Result.succeed({ icon: icon.success, label: label.success });
};

export const parseProjectFields = (
    fields: Map<string, ModalField>,
): Result.Result<EntryFields<OpenSourceProject>, string> => {
    const name = requiredText(fields, "name", "Name", 60);

    if (Result.isFailure(name)) return Result.fail(name.failure);

    const url = requiredUrl(
        fields,
        "url",
        "URL",
        HttpsUrl,
        "an https:// link with no port or credentials",
    );

    if (Result.isFailure(url)) return Result.fail(url.failure);
    const description = requiredText(fields, "description", "Description", 120);

    if (Result.isFailure(description)) return Result.fail(description.failure);

    return Result.succeed({
        name: name.success,
        url: url.success,
        description: description.success,
    });
};

export const parseSocialFields = (
    fields: Map<string, ModalField>,
): Result.Result<EntryFields<SocialLink>, string> => {
    const label = requiredText(fields, "label", "Label", 40);

    if (Result.isFailure(label)) return Result.fail(label.failure);
    const url = requiredUrl(fields, "url", "URL", LinkUrl, "an https:// or mailto: link");

    if (Result.isFailure(url)) return Result.fail(url.failure);
    const icon = requiredIcon(fields, SocialIcon, "Pick an icon for the link.");

    if (Result.isFailure(icon)) return Result.fail(icon.failure);

    return Result.succeed({ label: label.success, url: url.success, icon: icon.success });
};
