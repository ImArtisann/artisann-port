import { Announcement } from "#components/Announcement";
import { FOCUS, MAIN } from "#components/Classes";
import { HeartButton } from "#components/HeartButton";
import { HeartCount } from "#components/HeartCount";
import { NotFound } from "#components/NotFound";
import { Panel } from "#components/Panel";
import { SiteHead } from "#components/SiteHead";
import { CatsApiFailure, failureMessage } from "#domain/ApiFailure";
import {
    CatPhotoKey,
    DeckPhoto,
    MAX_COMMENTS_PER_PHOTO,
    PhotoComment,
    PhotoId,
} from "#domain/Contracts";
import { Hearts, showPhoto } from "#domain/Heart";
import { PageStatus, settledStatus } from "#domain/PageStatus";
import { GetPhoto, type LoadedPhoto } from "#queries/GetPhoto";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { CommentForm } from "../../comments/components/CommentForm.ts";
import { CommentList } from "../../comments/components/CommentList.ts";
import { CommentWriter } from "../../comments/services/CommentWriter.ts";
import { PhotoCountsFeed } from "../../photos/services/PhotoCountsFeed.ts";

export const PhotoPageMessage = UiSchema.TaggedEnum({
    LoadedPhoto: { status: PageStatus },
    ClickedRetry: {},
    ClickedHeart: {},
    UpdatedCommentDraft: { body: Schema.String },
    SubmittedComment: {},
    SucceededPostComment: { submitted: Schema.String, comment: PhotoComment },
    FailedPostComment: { message: Schema.String },
    ChangedPhotoCount: { key: CatPhotoKey, likes: Schema.Finite },
    FailedImage: { key: CatPhotoKey },
    Ticked: { now: Schema.Finite },
});

export type PhotoPageMessage = typeof PhotoPageMessage.Type;

export const PhotoPageEvents = UiSchema.TaggedEnum({
    /** The photo loaded, turned out missing, or failed to; the page shows what it will show. */
    Loaded: { status: PageStatus },
    /** The visitor asked for the photo again. */
    Retried: {},
    /** The heart button asks to heart the photo. */
    RequestedHeart: { photo: DeckPhoto },
    /** The server reported a count for the photo. */
    Counted: { key: CatPhotoKey, likes: Schema.Finite },
    /** The server refused a comment, for the reason given. */
    Refused: { message: Schema.String },
});

export const PhotoPageProps = Schema.Struct({
    id: PhotoId,
    /** The navigation that shows this page; each one loads the photo again. */
    visit: Schema.Finite,
    hearts: Hearts,
    announcement: Schema.String,
});

export type PhotoPageProps = typeof PhotoPageProps.Type;

export const PhotoPageModel = Schema.Struct({
    draft: Schema.String,
    sending: Schema.Boolean,
    /** The comments the visitor posted here, newest first. */
    posted: Schema.Array(PhotoComment),
    failedImages: Schema.Array(CatPhotoKey),
    /** The minute clock's last tick; until then times count from when the photo loaded. */
    now: Schema.NullOr(Schema.Finite),
});

export type PhotoPageModel = typeof PhotoPageModel.Type;

/**
 * Posts the trimmed draft as the visitor's comment on the photo. The root's `CommentWriter` runs
 * the write, so leaving the page drops only the answer, never the comment.
 */
export class PostComment extends Command.Service<PostComment>()("comments/PostComment", {
    args: { key: CatPhotoKey, submitted: Schema.String },
    success: PhotoPageMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const writer = yield* CommentWriter;

            return ({ key, submitted }) =>
                writer.post({ key, body: submitted.trim() }).pipe(
                    Effect.match({
                        onSuccess: ({ comment }) =>
                            PhotoPageMessage.SucceededPostComment({ submitted, comment }),
                        onFailure: (failure) =>
                            PhotoPageMessage.FailedPostComment({
                                message: failureMessage(failure),
                            }),
                    }),
                );
        }),
    );
}

/** Fetches the visit's photo again. */
export const ReloadPhoto = Command.make(
    "photos/ReloadPhoto",
    { args: { id: PhotoId, visit: Schema.Finite } },
    (args) => GetPhoto.invalidate(args).pipe(Effect.as(Component.noop)),
);

type PhotoResult = AsyncResult.AsyncResult<LoadedPhoto, CatsApiFailure>;

const isLoading = (result: PhotoResult) => AsyncResult.isInitial(result) || result.waiting;

/** A photo the backend doesn't have shows the 404 page. */
const photoStatus = (result: PhotoResult): PageStatus =>
    AsyncResult.isSuccess(result) && result.value.detail === null
        ? "Missing"
        : settledStatus(result);

/** The loaded photo with its comments, the visitor's own posts first; none while it can't show. */
const shownPhoto = (result: PhotoResult, model: PhotoPageModel, hearts: Hearts) =>
    AsyncResult.isSuccess(result)
        ? Option.map(Option.fromNullishOr(result.value.detail), (detail) => ({
              photo: showPhoto(detail.photo, hearts),
              comments: [
                  ...model.posted,
                  ...detail.comments.filter(
                      (comment) => !model.posted.some((posted) => posted.id === comment.id),
                  ),
              ].slice(0, MAX_COMMENTS_PER_PHOTO),
              now: DateTime.makeUnsafe(model.now ?? result.value.loadedAt),
          }))
        : Option.none();

export const PhotoPageNoDeps = Html.component({
    name: "PhotoPage",
    props: PhotoPageProps,
    model: PhotoPageModel,
    message: PhotoPageMessage,
    events: PhotoPageEvents,
    queries: {
        photo: {
            query: GetPhoto,
            args: ({ props }) => ({ id: props.id, visit: props.visit }),
            onChange: (result) =>
                isLoading(result)
                    ? undefined
                    : PhotoPageMessage.LoadedPhoto({ status: photoStatus(result) }),
        },
    },
    // Each navigation loads the photo again, so history keeps nothing of this one.
    restore: false,
}).make({
    init: () => ({ draft: "", sending: false, posted: [], failedImages: [], now: null }),
    update: {
        LoadedPhoto: ($, { status }) => $.emit(PhotoPageEvents.Loaded({ status })),
        ClickedRetry: ($) =>
            $.evolve({ now: null })
                .run(ReloadPhoto.make({ id: $.props.id, visit: $.props.visit }))
                .emit(PhotoPageEvents.Retried()),
        ClickedHeart: ($) =>
            Option.match(
                Option.filter(
                    shownPhoto($.queries.photo, $.model, $.props.hearts),
                    ({ photo }) => !photo.hearted,
                ),
                {
                    onNone: () => $.model,
                    onSome: ({ photo }) => $.emit(PhotoPageEvents.RequestedHeart({ photo })),
                },
            ),
        UpdatedCommentDraft: ($, { body }) => $.evolve({ draft: body }),
        SubmittedComment: ($) =>
            Option.match(shownPhoto($.queries.photo, $.model, $.props.hearts), {
                onNone: () => $.model,
                onSome: ({ photo }) =>
                    $.model.sending || $.model.draft.trim().length === 0
                        ? $.model
                        : $.evolve({ sending: true }).run(
                              PostComment.make({ key: photo.key, submitted: $.model.draft }),
                          ),
            }),
        SucceededPostComment: ($, { submitted, comment }) =>
            $.evolve({
                sending: false,
                draft: (draft) => (draft === submitted ? "" : draft),
                posted: (posted) => [
                    comment,
                    ...posted.filter((existing) => existing.id !== comment.id),
                ],
            }),
        FailedPostComment: ($, { message }) =>
            $.evolve({ sending: false }).emit(PhotoPageEvents.Refused({ message })),
        ChangedPhotoCount: ($, { key, likes }) => $.emit(PhotoPageEvents.Counted({ key, likes })),
        FailedImage: ($, { key }) => $.evolve({ failedImages: (keys) => [...keys, key] }),
        Ticked: ($, { now }) => $.evolve({ now }),
    },
    subscriptions: ({ model, props, queries }) => [
        Option.match(shownPhoto(queries.photo, model, props.hearts), {
            onNone: () => null,
            onSome: ({ photo }) =>
                Subscription.make("counts", photo.key, (watched) =>
                    Stream.unwrap(PhotoCountsFeed.useSync((feed) => feed.watch(watched))).pipe(
                        Stream.map((likes) =>
                            PhotoPageMessage.ChangedPhotoCount({ key: watched, likes }),
                        ),
                        // A failed watch leaves the shown count as it is, once its cause is logged.
                        Stream.catchCause((cause) =>
                            Stream.fromEffectDrain(
                                Effect.logWarning("The photo's count watch stopped", cause),
                            ),
                        ),
                    ),
                ),
        }),
        Subscription.make(
            "clock",
            Stream.tick("1 minute").pipe(
                Stream.mapEffect(() =>
                    Effect.map(Clock.currentTimeMillis, (now) => PhotoPageMessage.Ticked({ now })),
                ),
            ),
        ),
    ],
    head: ({ model, props, queries }) =>
        SiteHead(
            "A cat · Jake's Cats",
            Option.map(shownPhoto(queries.photo, model, props.hearts), ({ photo }) => photo),
        ),
    view: (h, model) => {
        const result = h.queries.photo;

        if (isLoading(result))
            return h.main
                .class(`${MAIN} py-16 text-center`)
                .children(h.p.class("text-pass text-sm").children("Fetching a cat…"));

        if (AsyncResult.isFailure(result))
            return h.main
                .class(MAIN)
                .children(
                    Panel(
                        h,
                        "Cats are napping",
                        "Try again in a moment.",
                        Option.some(PhotoPageMessage.ClickedRetry()),
                    ),
                );

        return Option.match(shownPhoto(result, model, h.props.hearts), {
            onNone: () => NotFound(h),
            onSome: ({ photo, comments, now }) =>
                h.main.class(MAIN).children(
                    h.a
                        .attrs({
                            href: "/",
                            class: `text-pass hover:text-ink self-start text-sm font-medium ${FOCUS}`,
                        })
                        .children("← Back to the deck"),
                    model.failedImages.includes(photo.key)
                        ? h.div
                              .class(
                                  "bg-card text-pass flex aspect-4/5 w-full max-w-md items-center justify-center self-center rounded-2xl",
                              )
                              .children("Photo unavailable")
                        : h.img
                              .attrs({
                                  decoding: "async",
                                  class: "bg-card border-line w-full max-w-md self-center rounded-2xl border object-cover",
                                  src: photo.url,
                                  alt: "A cat",
                              })
                              .on("error", PhotoPageMessage.FailedImage({ key: photo.key })),
                    h.div
                        .class("flex items-center justify-between gap-4")
                        .children(
                            HeartCount(h, photo.likes),
                            HeartButton(h, photo, PhotoPageMessage.ClickedHeart()),
                        ),
                    Announcement(h, h.props.announcement),
                    h.section
                        .attrs({ "aria-label": "Comments", class: "flex flex-col gap-4" })
                        .children(
                            h.h2
                                .class("font-display text-ink text-xl font-bold")
                                .children("Comments"),
                            CommentForm(h, model, {
                                updated: (body) => PhotoPageMessage.UpdatedCommentDraft({ body }),
                                submitted: PhotoPageMessage.SubmittedComment(),
                            }),
                            CommentList(h, comments, now),
                        ),
                ),
        });
    },
});

export const PhotoPage = PhotoPageNoDeps.pipe(
    Component.provide([GetPhoto.layer, PostComment.layer]),
);
