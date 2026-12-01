import * as Schema from "effect/Schema";
import { defineMessageUnion } from "foldkit/message";
import { DeckPhoto, LeaderboardEntry, PhotoComment, PhotoDetail } from "./contracts.ts";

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

export const Flags = Page;

export type Flags = Page;

export const Model = Schema.Struct({
    page: Page,
    index: Schema.Number,
    generation: Schema.Number,
    scroll: Schema.Number,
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

export type Model = typeof Model.Type;

const SwipeDirection = Schema.Literals(["left", "right"]);

export const Message = defineMessageUnion({
    RequestedSwipe: { direction: SwipeDirection },
    Swiped: { direction: SwipeDirection, generation: Schema.Number, turn: Schema.Number },
    Heart: {},
    HeartSucceeded: { key: Schema.String, likes: Schema.Number },
    /** `uncertain`: the server may have stored the heart (timeout or 5xx). */
    HeartFailed: {
        key: Schema.String,
        message: Schema.String,
        uncertain: Schema.Boolean,
        /** The stored count when a read-back proved the heart absent. */
        observedLikes: Schema.NullOr(Schema.Number),
    },
    /** The visitor's stored heart, read back after an uncertain failure. */
    HeartReconciled: {
        key: Schema.String,
        hearted: Schema.Boolean,
        likes: Schema.Number,
        message: Schema.String,
    },
    CountChanged: { key: Schema.String, likes: Schema.Number },
    DraftChanged: { body: Schema.String },
    PostComment: {},
    CommentSucceeded: {
        generation: Schema.Number,
        submitted: Schema.String,
        comment: PhotoComment,
    },
    CommentFailed: { generation: Schema.Number, message: Schema.String },
    Navigate: { href: Schema.String, external: Schema.Boolean },
    LoadPage: { path: Schema.String, scroll: Schema.Number },
    PageLoaded: { generation: Schema.Number, page: Page },
    Retry: {},
    ImageFailed: { key: Schema.String },
    DismissToast: {},
    Tick: { now: Schema.Number },
    Noop: {},
});

export type Message = typeof Message.Type;

const PHOTO_PATH = /^\/photos\/[0-9]{17,20}$/u;

const pageKind = (path: string): Page["kind"] => {
    if (path === "/") return "Home";

    if (path === "/top") return "Top";

    return PHOTO_PATH.test(path) ? "Photo" : "NotFound";
};

export const emptyPage = (rawPath: string, now: number): Page => {
    // Like the retired router, a non-root trailing slash does not change the route.
    const path = rawPath.replace(/(?<=.)\/+$/u, "");

    return {
        path,
        kind: pageKind(path),
        phase: "Ready",
        photos: [],
        entries: [],
        detail: null,
        now,
    };
};

export const currentPhoto = (model: Model) =>
    model.page.kind === "Home"
        ? model.page.photos[model.index % model.page.photos.length]
        : model.page.detail?.photo;
