import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { PhotoKey, VisitorId, Timestamp } from "./photo.id.ts";
import { HeartRecorded } from "./heart-photo.command.ts";
import { CommentAccepted, CommentBody, CommentId } from "./accept-comment.command.ts";

export class ImportConflict extends Domain.Rejection("ImportConflict") {}

/** A source heart carries no comment fields. */
export const ImportedHeart = Schema.Struct({
    kind: Schema.Literal("heart"),
    visitorId: VisitorId,
    createdAt: Timestamp,
    commentId: Schema.Null,
    body: Schema.Null,
});

export type ImportedHeart = typeof ImportedHeart.Type;

/** A source comment keeps its original ID and a body the live command would accept. */
export const ImportedComment = Schema.Struct({
    kind: Schema.Literal("comment"),
    visitorId: VisitorId,
    createdAt: Timestamp,
    commentId: CommentId,
    body: CommentBody,
});

export type ImportedComment = typeof ImportedComment.Type;

export class ImportPhotoFact extends Domain.Command("ImportPhotoFact", {
    input: {
        photoKey: PhotoKey,
        kind: Schema.Literals(["heart", "comment"]),
        visitorId: VisitorId,
        createdAt: Timestamp,
        commentId: Schema.NullOr(Schema.Int),
        body: Schema.NullOr(Schema.String),
    },
    events: [HeartRecorded, CommentAccepted],
    rejects: [ImportConflict],
}) {}
