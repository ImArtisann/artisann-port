import { Command, Component, Head, Router, Subscription, type Renderer } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import { catsHttp } from "./api.ts";
import {
    AppMessage,
    AppModel,
    AppProps,
    currentPhoto,
    emptyPage,
    SwipeDirection,
    type Page,
} from "./app-state.ts";
import { exitCard } from "./components/deck-motion.ts";
import { failureMessage } from "./components/toast-message.ts";
import {
    MAX_COMMENTS_PER_PHOTO,
    SITE_OG_IMAGE_URL,
    SITE_URL,
    photoIdFromKey,
    photoPagePath,
    type DeckPhoto,
} from "./contracts.ts";
import { loadPage, pageFailure } from "./page.ts";
import { PhotoCountsFeed } from "./photo-counts.ts";
import { CatsRoute } from "./routes.ts";
import { ScrollMemory, ScrollTarget } from "./scroll.ts";
import { AppView } from "./view.ts";

export class LoadPage extends Command.Service<LoadPage>()("cats/LoadPage", {
    args: { route: CatsRoute, generation: Schema.Number },
    success: AppMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient;
            return ({ route, generation }) =>
                Effect.gen(function* () {
                    const now = yield* Clock.currentTimeMillis;
                    const page = yield* loadPage(route, now, { origin: "" }).pipe(
                        Effect.catch(() => Effect.succeed(pageFailure(route, now))),
                    );
                    return AppMessage.CompletedLoadPage({ generation, page });
                }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        }),
    );
}

export class HeartPhoto extends Command.Service<HeartPhoto>()("cats/HeartPhoto", {
    args: { key: Schema.String },
    success: AppMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient;
            return ({ key }) =>
                catsHttp.heart({ key }).pipe(
                    Effect.match({
                        onSuccess: (result) =>
                            AppMessage.SucceededHeartPhoto({
                                key: result.key,
                                likes: result.likes,
                            }),
                        onFailure: (error) =>
                            AppMessage.FailedHeartPhoto({
                                key,
                                message: failureMessage(error),
                                uncertain: error.status === 0 || error.status >= 500,
                            }),
                    }),
                    Effect.provideService(HttpClient.HttpClient, http),
                );
        }),
    );
}

/** Reads the visitor's stored heart back; a failed read leaves nothing proven. */
export class ReadHeart extends Command.Service<ReadHeart>()("cats/ReadHeart", {
    args: { key: Schema.String, message: Schema.String },
    success: AppMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient;
            return ({ key, message }) => {
                const id = photoIdFromKey(key);
                const unresolved = AppMessage.FailedReadHeart({ key, message });
                return id === null
                    ? Effect.succeed(unresolved)
                    : catsHttp.photo(id).pipe(
                          Effect.match({
                              onSuccess: ({ photo }) =>
                                  AppMessage.SucceededReadHeart({
                                      key,
                                      hearted: photo.hearted,
                                      likes: photo.likes,
                                      message,
                                  }),
                              onFailure: () => unresolved,
                          }),
                          Effect.provideService(HttpClient.HttpClient, http),
                      );
            };
        }),
    );
}

export class PostComment extends Command.Service<PostComment>()("cats/PostComment", {
    args: { key: Schema.String, submitted: Schema.String, generation: Schema.Number },
    success: AppMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const http = yield* HttpClient.HttpClient;
            return ({ key, submitted, generation }) =>
                catsHttp.comment({ key, body: submitted.trim() }).pipe(
                    Effect.match({
                        onSuccess: ({ comment }) =>
                            AppMessage.SucceededPostComment({ generation, submitted, comment }),
                        onFailure: (error) =>
                            AppMessage.FailedPostComment({
                                generation,
                                message: failureMessage(error),
                            }),
                    }),
                    Effect.provideService(HttpClient.HttpClient, http),
                );
        }),
    );
}

export class ExitCard extends Command.Service<ExitCard>()("cats/ExitCard", {
    args: { direction: SwipeDirection, generation: Schema.Number, turn: Schema.Number },
    success: AppMessage,
}) {
    static readonly layer = this.toLayer((swipe) =>
        exitCard(swipe.direction).pipe(Effect.as(AppMessage.CompletedExitCard(swipe))),
    );
}

export class RestoreScroll extends Command.Service<RestoreScroll>()("cats/RestoreScroll", {
    args: { target: ScrollTarget },
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const memory = yield* ScrollMemory;
            return ({ target }) => memory.restore(target);
        }),
    );
}

type AppCommand = Command.Command<
    AppMessage | Component.Noop,
    LoadPage | HeartPhoto | ReadHeart | PostComment | ExitCard | RestoreScroll
>;

interface Next {
    readonly model: AppModel;
    readonly commands: ReadonlyArray<AppCommand>;
}

const mapPhotos = (page: Page, f: (photo: DeckPhoto) => DeckPhoto): Page => ({
    ...page,
    photos: page.photos.map(f),
    entries: page.entries.map((entry) => ({ ...entry, photo: f(entry.photo) })),
    detail: page.detail === null ? null : { ...page.detail, photo: f(page.detail.photo) },
});

const heart = (model: AppModel, photo: DeckPhoto | undefined): Next => {
    if (photo === undefined || photo.hearted || model.pendingHearts[photo.key] !== undefined)
        return { model, commands: [] };
    return {
        model: {
            ...model,
            page: mapPhotos(model.page, (entry) =>
                entry.key === photo.key
                    ? { ...entry, hearted: true, likes: entry.likes + 1 }
                    : entry,
            ),
            pendingHearts: {
                ...model.pendingHearts,
                [photo.key]: { before: photo, latest: null, settled: false },
            },
        },
        commands: [HeartPhoto.make({ key: photo.key })],
    };
};

const confirmHeart = (model: AppModel, key: string, stored: number): AppModel => {
    const pending = model.pendingHearts[key];
    if (pending === undefined || pending.settled) return model;
    const pendingHearts = { ...model.pendingHearts };
    const likes = Math.max(stored, pending.latest ?? 0);
    if (model.page.phase === "Loading")
        pendingHearts[key] = { ...pending, latest: likes, settled: true };
    else delete pendingHearts[key];
    return {
        ...model,
        pendingHearts,
        announcement: `Hearted. ${likes} ${likes === 1 ? "heart" : "hearts"} so far.`,
        page: mapPhotos(model.page, (photo) =>
            photo.key === key ? { ...photo, likes, hearted: true } : photo,
        ),
    };
};

/** `observedLikes`: the stored count when a read-back proved the heart absent. */
const dropHeart = (
    model: AppModel,
    key: string,
    message: string,
    observedLikes: number | null,
): AppModel => {
    const pending = model.pendingHearts[key];
    if (pending === undefined) return model;
    const pendingHearts = { ...model.pendingHearts };
    delete pendingHearts[key];
    return {
        ...model,
        pendingHearts,
        toast: message,
        page: mapPhotos(model.page, (photo) =>
            photo.key === key
                ? {
                      ...photo,
                      // Hearts are append-only: keep the newest count observed.
                      likes: Math.max(pending.latest ?? pending.before.likes, observedLikes ?? 0),
                      hearted: false,
                  }
                : photo,
        ),
    };
};

const showRoute = (model: AppModel, route: CatsRoute, restoring: boolean): Next => {
    const generation = model.generation + 1;
    return {
        model: {
            ...model,
            route,
            generation,
            restoring,
            page: { ...emptyPage(route, model.page.now), phase: "Loading" },
            index: 0,
            busy: false,
            draft: "",
            sending: false,
            toast: null,
            failedImages: [],
        },
        commands: [LoadPage.make({ route, generation })],
    };
};

const AppDef = Html.component({
    name: "App",
    props: AppProps,
    model: AppModel,
    message: AppMessage,
    // The server ships the whole page with every response, so history keeps nothing of it.
    restore: false,
});

export const AppNoDeps = AppDef.make({
    init: ($) =>
        $.set({
            route: $.props.route,
            page: $.props.initialPage,
            index: 0,
            generation: 0,
            restoring: false,
            busy: false,
            draft: "",
            sending: false,
            toast: null,
            announcement: "",
            failedImages: [],
            pendingHearts: {},
        }).run(RestoreScroll.make({ target: "Initial" })),
    update: {
        ChangedRoute: ($, { route, restoring }) => {
            const next = showRoute($.model, route, restoring);
            return $.set(next.model).run(...next.commands);
        },
        ClickedRetry: ($) => {
            const next = showRoute($.model, $.model.route, $.model.restoring);
            return $.set(next.model).run(...next.commands);
        },
        CompletedLoadPage: ($, { generation, page: loaded }) => {
            if (generation !== $.model.generation) return $.model;
            const page = mapPhotos(loaded, (photo) => {
                const pending = $.model.pendingHearts[photo.key];
                return pending === undefined
                    ? photo
                    : {
                          ...photo,
                          hearted: true,
                          likes: Math.max(
                              photo.likes,
                              pending.before.likes + 1,
                              pending.settled ? (pending.latest ?? 0) : 0,
                          ),
                      };
            });
            const pendingHearts = Object.fromEntries(
                Object.entries($.model.pendingHearts).filter(([, pending]) => !pending.settled),
            );
            return $.evolve({ page, pendingHearts }).run(
                RestoreScroll.make({ target: $.model.restoring ? "Saved" : "Top" }),
            );
        },
        RequestedSwipe: ($, { direction }) =>
            $.model.page.kind !== "Home" || $.model.busy || currentPhoto($.model) === undefined
                ? $.model
                : $.evolve({ busy: true }).run(
                      ExitCard.make({
                          direction,
                          generation: $.model.generation,
                          turn: $.model.index,
                      }),
                  ),
        CompletedExitCard: ($, { direction, generation, turn }) => {
            const model = $.model;
            if (
                !model.busy ||
                model.page.kind !== "Home" ||
                generation !== model.generation ||
                turn !== model.index
            )
                return model;
            const photo = currentPhoto(model);
            if (photo === undefined) return $.evolve({ busy: false });
            const next = direction === "right" ? heart(model, photo) : { model, commands: [] };
            return $.set({ ...next.model, busy: false, index: model.index + 1 }).run(
                ...next.commands,
            );
        },
        ClickedHeart: ($) => {
            const next = heart($.model, currentPhoto($.model));
            return $.set(next.model).run(...next.commands);
        },
        SucceededHeartPhoto: ($, { key, likes }) => confirmHeart($.model, key, likes),
        FailedHeartPhoto: ($, { key, message, uncertain }) => {
            if ($.model.pendingHearts[key] === undefined) return $.model;
            // The heart may already be stored: keep it pending until the read-back decides.
            return uncertain
                ? $.set($.model).run(ReadHeart.make({ key, message }))
                : dropHeart($.model, key, message, null);
        },
        SucceededReadHeart: ($, { key, hearted, likes, message }) =>
            hearted ? confirmHeart($.model, key, likes) : dropHeart($.model, key, message, likes),
        FailedReadHeart: ($, { key, message }) => dropHeart($.model, key, message, null),
        ChangedPhotoCount: ($, { key, likes }) => {
            const pending = $.model.pendingHearts[key];
            return $.evolve({
                pendingHearts: (pendingHearts) =>
                    pending === undefined
                        ? pendingHearts
                        : { ...pendingHearts, [key]: { ...pending, latest: likes } },
                // Hearts are append-only, so a late count can never lower the displayed one.
                page: (page) =>
                    mapPhotos(page, (photo) =>
                        photo.key === key
                            ? { ...photo, likes: Math.max(photo.likes, likes) }
                            : photo,
                    ),
            });
        },
        UpdatedCommentDraft: ($, { body }) => $.evolve({ draft: body }),
        SubmittedComment: ($) => {
            const photo = $.model.page.detail?.photo;
            if (photo === undefined || $.model.sending || $.model.draft.trim().length === 0)
                return $.model;
            return $.evolve({ sending: true }).run(
                PostComment.make({
                    key: photo.key,
                    submitted: $.model.draft,
                    generation: $.model.generation,
                }),
            );
        },
        SucceededPostComment: ($, { generation, submitted, comment }) => {
            const detail = $.model.page.detail;
            if (generation !== $.model.generation || detail === null) return $.model;
            return $.evolve({
                sending: false,
                draft: (draft) => (draft === submitted ? "" : draft),
                page: (page) => ({
                    ...page,
                    detail: {
                        ...detail,
                        comments: [
                            comment,
                            ...detail.comments.filter((existing) => existing.id !== comment.id),
                        ].slice(0, MAX_COMMENTS_PER_PHOTO),
                    },
                }),
            });
        },
        FailedPostComment: ($, { generation, message }) =>
            generation !== $.model.generation
                ? $.model
                : $.evolve({ sending: false, toast: message }),
        FailedImage: ($, { key }) => $.evolve({ failedImages: (keys) => [...keys, key] }),
        ExpiredToast: ($) => $.evolve({ toast: null }),
        Ticked: ($, { now }) => $.evolve({ page: (page) => ({ ...page, now }) }),
    },
    subscriptions: ({ model }) => {
        const photo = currentPhoto(model);
        return [
            Router.subscription(CatsRoute, model.route, (route, location) =>
                AppMessage.ChangedRoute({ route, restoring: location.action === "pop" }),
            ),
            model.page.phase === "Ready" &&
                photo !== undefined &&
                Subscription.make("counts", photo.key, (key) =>
                    Stream.unwrap(PhotoCountsFeed.useSync((feed) => feed.watch(key))).pipe(
                        Stream.map((likes) => AppMessage.ChangedPhotoCount({ key, likes })),
                        // A failed watch leaves the shown count as it is.
                        Stream.catchCause(() => Stream.empty),
                    ),
                ),
            model.toast !== null &&
                Subscription.make("toast", model.toast, () =>
                    Stream.fromEffect(
                        Effect.sleep("3200 millis").pipe(Effect.as(AppMessage.ExpiredToast())),
                    ),
                ),
            model.page.phase !== "Loading" &&
                Subscription.make(
                    "scroll",
                    Stream.unwrap(ScrollMemory.useSync((memory) => memory.track)),
                ),
            Subscription.make(
                "clock",
                Stream.tick("1 minute").pipe(
                    Stream.mapEffect(() =>
                        Effect.map(Clock.currentTimeMillis, (now) => AppMessage.Ticked({ now })),
                    ),
                ),
            ),
        ];
    },
    head: ({ model }) => {
        const { kind, path, detail } = model.page;
        const photo = detail?.photo;
        const photoPath = photo === undefined ? null : photoPagePath(photo.key);
        const image = photo?.url ?? SITE_OG_IMAGE_URL;
        const alt =
            photo === undefined ? "Pixel-art cats — Jake's Cats, created by artisann" : "A cat";
        return [
            Head.title(
                kind === "Top"
                    ? "Top cats · Jake's Cats"
                    : kind === "Photo" || path.startsWith("/photos/")
                      ? "A cat · Jake's Cats"
                      : "Jake's Cats",
            ),
            HtmlHead.lang("en"),
            HtmlHead.meta({
                property: "og:url",
                content: photoPath === null ? SITE_URL : `${SITE_URL}${photoPath}`,
            }),
            HtmlHead.meta({ property: "og:image", content: image }),
            HtmlHead.meta({ property: "og:image:alt", content: alt }),
            HtmlHead.meta({ name: "twitter:image", content: image }),
            HtmlHead.meta({ name: "twitter:image:alt", content: alt }),
        ];
    },
    view: AppView,
});

export const App = AppNoDeps.pipe(
    Component.provide(
        Layer.mergeAll(
            LoadPage.layer,
            HeartPhoto.layer,
            ReadHeart.layer,
            PostComment.layer,
            ExitCard.layer,
            RestoreScroll.layer,
            PhotoCountsFeed.layer,
        ).pipe(Layer.provideMerge(ScrollMemory.layer)),
    ),
);

const decodeRootModel = Schema.decodeUnknownEffect(Schema.toCodecJson(AppModel));

/**
 * The props the server rendered with, read back from the root's Model in the page state, so the
 * page data ships once. They match because the server runs `init` and no `update`: the Model
 * still holds the route and the page exactly as `init` copied them from the props.
 */
export const appPropsFromState = (state: Renderer.State) =>
    Effect.map(decodeRootModel(state[`/${AppNoDeps.definition.name}`]), (model): AppProps => ({
        route: model.route,
        initialPage: model.page,
    }));
