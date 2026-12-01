import { UiSchema } from "@effect/ui";
import * as Schema from "effect/Schema";
import { DeckPhoto, LeaderboardEntry, PhotoComment, PhotoDetail } from "./contracts.ts";
import { CatsRoute } from "./routes.ts";

export const Page = Schema.Struct({
    path: Schema.String,
    kind: Schema.Literals(["Home", "Top", "Photo", "NotFound"]),
    phase: Schema.Literals(["Ready", "Loading", "Failed"]),
    photos: Schema.Array(DeckPhoto),
    entries: Schema.Array(LeaderboardEntry),
    detail: Schema.NullOr(PhotoDetail),
    now: Schema.Number,
});
export type Page = typeof Page.Type;

export const SwipeDirection = Schema.Literals(["left", "right"]);

export const AppProps = Schema.Struct({
    route: CatsRoute,
    /** The page the server loaded for the first request; later pages load on navigation. */
    initialPage: Page,
});
export type AppProps = typeof AppProps.Type;

export const AppModel = Schema.Struct({
    route: CatsRoute,
    page: Page,
    index: Schema.Number,
    generation: Schema.Number,
    /** Whether the page being shown returns to the history entry's saved scroll position. */
    restoring: Schema.Boolean,
    busy: Schema.Boolean,
    draft: Schema.String,
    sending: Schema.Boolean,
    toast: Schema.NullOr(Schema.String),
    announcement: Schema.String,
    failedImages: Schema.Array(Schema.String),
    pendingHearts: Schema.Record(
        Schema.String,
        Schema.Struct({
            before: DeckPhoto,
            latest: Schema.NullOr(Schema.Number),
            /** Confirmed while a page load was in flight; that load can predate the heart. */
            settled: Schema.Boolean,
        }),
    ),
});
export type AppModel = typeof AppModel.Type;

export const AppMessage = UiSchema.TaggedEnum({
    ChangedRoute: { route: CatsRoute, restoring: Schema.Boolean },
    CompletedLoadPage: { generation: Schema.Number, page: Page },
    ClickedRetry: {},
    /** The skip and heart buttons, a drag and the arrow keys all ask for a swipe. */
    RequestedSwipe: { direction: SwipeDirection },
    CompletedExitCard: {
        direction: SwipeDirection,
        generation: Schema.Number,
        turn: Schema.Number,
    },
    ClickedHeart: {},
    SucceededHeartPhoto: { key: Schema.String, likes: Schema.Number },
    /** `uncertain`: the server may have stored the heart (timeout or 5xx). */
    FailedHeartPhoto: { key: Schema.String, message: Schema.String, uncertain: Schema.Boolean },
    /** The visitor's stored heart, read back after an uncertain failure. */
    SucceededReadHeart: {
        key: Schema.String,
        hearted: Schema.Boolean,
        likes: Schema.Number,
        message: Schema.String,
    },
    FailedReadHeart: { key: Schema.String, message: Schema.String },
    ChangedPhotoCount: { key: Schema.String, likes: Schema.Number },
    UpdatedCommentDraft: { body: Schema.String },
    SubmittedComment: {},
    SucceededPostComment: {
        generation: Schema.Number,
        submitted: Schema.String,
        comment: PhotoComment,
    },
    FailedPostComment: { generation: Schema.Number, message: Schema.String },
    FailedImage: { key: Schema.String },
    ExpiredToast: {},
    Ticked: { now: Schema.Number },
});
export type AppMessage = typeof AppMessage.Type;

export const emptyPage = (route: CatsRoute, now: number): Page => ({
    path: CatsRoute.printPath(route),
    kind: route._tag,
    phase: "Ready",
    photos: [],
    entries: [],
    detail: null,
    now,
});

export const currentPhoto = (model: AppModel) =>
    model.page.kind === "Home"
        ? model.page.photos[model.index % model.page.photos.length]
        : model.page.detail?.photo;
