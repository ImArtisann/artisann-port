import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { PhotoKey } from "./photo.id.ts";
import { HeartPhoto, HeartRecorded } from "./heart-photo.command.ts";
import {
    AcceptComment,
    CommentAccepted,
    CommentBody,
    InvalidComment,
    StoredComment,
} from "./accept-comment.command.ts";
import {
    ImportPhotoFact,
    ImportConflict,
    ImportedComment,
    ImportedHeart,
} from "./import-photo-fact.command.ts";

export const PhotoState = Schema.Struct({
    hearts: Schema.Record(Schema.String, Schema.String),
    likes: Schema.Int,
    comments: Schema.Array(StoredComment),
    nextCommentId: Schema.Int,
});

export type PhotoState = typeof PhotoState.Type;

const isCommentBody = Schema.is(CommentBody);

const sameComment = Schema.toEquivalence(StoredComment);

/** A replayed heart is a no-op; the same visitor with another time is a conflict. */
function importHeart(state: PhotoState, heart: ImportedHeart) {
    const existing = state.hearts[heart.visitorId];

    if (existing !== undefined) return existing === heart.createdAt ? [] : new ImportConflict();

    return [
        new HeartRecorded({
            visitorId: heart.visitorId,
            createdAt: heart.createdAt,
            likesAfter: state.likes + 1,
        }),
    ];
}

/** A replayed comment is a no-op; another comment under the same ID is a conflict. */
function importComment(state: PhotoState, imported: ImportedComment) {
    const comment = {
        id: imported.commentId,
        visitorId: imported.visitorId,
        body: imported.body,
        createdAt: imported.createdAt,
    };

    const existing = state.comments.find((stored) => stored.id === comment.id);

    if (existing !== undefined) return sameComment(existing, comment) ? [] : new ImportConflict();

    return [new CommentAccepted({ comment })];
}

export class Photo extends Domain.Aggregate("Photo", {
    id: PhotoKey,
    state: PhotoState,
    initial: { hearts: {}, likes: 0, comments: [], nextCommentId: 1 },
    commands: [HeartPhoto, AcceptComment, ImportPhotoFact],
    keyOf: (command) => command.photoKey,
    decide: {
        HeartPhoto: (state, command, { now }) =>
            state.hearts[command.visitorId] !== undefined
                ? []
                : [
                      new HeartRecorded({
                          visitorId: command.visitorId,
                          createdAt: DateTime.formatIso(now),
                          likesAfter: state.likes + 1,
                      }),
                  ],
        AcceptComment: (state, command, { now }) => {
            const body = command.body.trim();

            if (!isCommentBody(body)) return new InvalidComment();

            return [
                new CommentAccepted({
                    comment: {
                        id: state.nextCommentId,
                        visitorId: command.visitorId,
                        body,
                        createdAt: DateTime.formatIso(now),
                    },
                }),
            ];
        },
        ImportPhotoFact: (state, command) =>
            Match.value(command).pipe(
                Match.when(Schema.is(ImportedHeart), (heart) => importHeart(state, heart)),
                Match.when(Schema.is(ImportedComment), (comment) => importComment(state, comment)),
                Match.orElse(() => new ImportConflict()),
            ),
    },
    evolve: {
        HeartRecorded: (state, event) => ({
            ...state,
            hearts: { ...state.hearts, [event.visitorId]: event.createdAt },
            likes: event.likesAfter,
        }),
        CommentAccepted: (state, event) => ({
            ...state,
            comments: [...state.comments, event.comment],
            nextCommentId: Math.max(state.nextCommentId, event.comment.id + 1),
        }),
    },
    reply: {
        HeartPhoto: (state) => ({ likes: state.likes }),
        AcceptComment: (_state, events) => ({
            comment:
                events.find((event) => Predicate.isTagged(event, "CommentAccepted"))?.comment ??
                null,
        }),
    },
}) {}
