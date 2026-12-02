/**
 * Modal field extraction.
 *
 * dfx's `Ix.modalValue` only descends `components` arrays and misses the
 * `component` (singular) child of Label components, so every modal field would
 * read as missing. This walker understands both shapes and returns a typed
 * map: text inputs record `custom_id → value`, selects record
 * `custom_id → values`.
 */
import * as Option from "effect/Option";
import type * as Discord from "dfx/types";

/** Component type numbers from the Discord component reference. */
const ACTION_ROW = 1;

const STRING_SELECT = 3;

const TEXT_INPUT = 4;

const LABEL = 18;

/**
 * One extracted modal field: a select's chosen values, or a text input's value
 * as the only element, so every reader handles both kinds the same way.
 */
export type ModalField = readonly string[];

/**
 * The top-level modal submission component union (action row | label | text
 * display). dfx re-exports `APIModalSubmission` but not its component union,
 * so it is read off the payload type itself.
 */
type SubmissionComponent = Discord.APIModalSubmission["components"][number];

/** The only submission component wrapping a child: the Label. */
type LabeledComponent = Extract<SubmissionComponent, { component: unknown }>;

/** The only submission component holding a list of children: the Action Row. */
type RowComponent = Extract<SubmissionComponent, { components: readonly unknown[] }>;

/** Leaf modal components: what a Label or an Action Row directly contains. */
type LeafComponent = LabeledComponent["component"] | RowComponent["components"][number];

/**
 * The fields one component carries, descending into Action Rows and Labels.
 * Text displays, radio groups, checkboxes and other select kinds carry no
 * field any of this bot's modals use.
 */
const fieldsOf = (
    component: SubmissionComponent | LeafComponent,
): ReadonlyArray<readonly [string, ModalField]> => {
    switch (component.type) {
        case ACTION_ROW:
            return component.components.flatMap(fieldsOf);
        case LABEL:
            return fieldsOf(component.component);
        case TEXT_INPUT:
            return [[component.custom_id, [component.value]]];
        case STRING_SELECT:
            return [[component.custom_id, component.values]];
        default:
            return [];
    }
};

/**
 * Extract every field of a modal submission. Later components with the same
 * `custom_id` win; Discord guarantees unique ids inside one modal.
 */
export function modalFields(data: Discord.APIModalSubmission): Map<string, ModalField> {
    return new Map(data.components.flatMap(fieldsOf));
}

/**
 * Read one field as its first chosen/text value. A select with no selection
 * (not possible here — every select is `required: true`) reads as `Option.none()`.
 */
export function textField(fields: Map<string, ModalField>, name: string): Option.Option<string> {
    return Option.fromUndefinedOr(fields.get(name)?.[0]);
}

/** Read one field as a select's chosen values; a text input reads as `[value]`. */
export function selectValues(fields: Map<string, ModalField>, name: string): readonly string[] {
    return fields.get(name) ?? [];
}
