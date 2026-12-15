import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { PhotoKey, VisitorId, Timestamp } from "./photo.id.ts";

/** Comment IDs count up from 1 per photo. */
export const CommentId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** An accepted comment body: non-empty and at most 280 characters. */
export const CommentBody = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(280)).pipe(
    Schema.brand("Cats.CommentBody"),
);

export type CommentBody = typeof CommentBody.Type;

export const StoredComment = Schema.Struct({
    id: Schema.Int,
    visitorId: VisitorId,
    body: Schema.String,
    createdAt: Timestamp,
});

export class InvalidComment extends Domain.Rejection("InvalidComment") {}

export class CommentAccepted extends Domain.Event("CommentAccepted", {
    comment: StoredComment,
}) {}

// Only the trusted adapter sends this command, after moderation and existence checks.
export class AcceptComment extends Domain.Command("AcceptComment", {
    input: { photoKey: PhotoKey, visitorId: VisitorId, body: Schema.String },
    events: [CommentAccepted],
    rejects: [InvalidComment],
    reply: { comment: Schema.NullOr(StoredComment) },
}) {}
