import { VisitorNote } from "@artisann-port/portfolio-domain/content";
import { Schema } from "effect";

/** A note this browser sent, shown to its visitor until the owner approves or removes it. */
export const LocalNote = Schema.Struct({
    id: VisitorNote.fields.id,
    name: VisitorNote.fields.name,
    body: VisitorNote.fields.body,
    submittedAt: VisitorNote.fields.submittedAt,
});

export type LocalNote = typeof LocalNote.Type;

/** The local notes as this browser stores them: a JSON array. */
export const StoredLocalNotes = Schema.fromJsonString(Schema.Array(LocalNote));
