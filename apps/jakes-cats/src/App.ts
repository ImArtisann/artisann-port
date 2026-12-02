import { FOCUS } from "#components/Classes";
import { failureMessage, isUncertain } from "#domain/ApiFailure";
import { DeckPhoto, decodeCatPhotoKey, photoIdOf, SITE_MARK_URL } from "#domain/Contracts";
import {
    confirmHeart,
    countHeart,
    dropHeart,
    heartedAnnouncement,
    Hearts,
    isPending,
    requestHeart,
} from "#domain/Heart";
import { PageStatus } from "#domain/PageStatus";
import { Command, Component, Router, Subscription, UiSchema } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { CommentWriter } from "./comments/services/CommentWriter.ts";
import { HomePage } from "./pages/HomePage.ts";
import { NotFoundPage } from "./pages/NotFoundPage.ts";
import { PhotoPage } from "./pages/photos/PhotoPage.ts";
import { TopPage } from "./pages/top/TopPage.ts";
import { CatsApi } from "./photos/services/CatsApi.ts";
import { PhotoCountsFeed } from "./photos/services/PhotoCountsFeed.ts";
import { AppRoute } from "./routes.ts";
import { ScrollMemory, ScrollTarget } from "./scroll/services/ScrollMemory.ts";

export const AppMessage = UiSchema.TaggedEnum({
    ChangedRoute: { route: AppRoute, restoring: Schema.Boolean },
    /** A page's data loaded, turned out missing, or failed to. */
    LoadedPage: { status: PageStatus },
    /** A page asked for its data again. */
    RetriedPage: {},
    /** The deck and the photo page both ask for hearts. */
    RequestedHeart: { photo: DeckPhoto },
    /** The deck and the photo page both report live counts. */
    CountedPhoto: { key: Schema.String, likes: Schema.Finite },
    RefusedPhotoPage: { message: Schema.String },
    SucceededHeartPhoto: { key: Schema.String, likes: Schema.Finite },
    /** `uncertain`: the server may have stored the heart (timeout or 5xx). */
    FailedHeartPhoto: { key: Schema.String, message: Schema.String, uncertain: Schema.Boolean },
    /** The visitor's stored heart, read back after an uncertain failure. */
    SucceededReadHeart: {
        key: Schema.String,
        hearted: Schema.Boolean,
        likes: Schema.Finite,
        message: Schema.String,
    },
    FailedReadHeart: { key: Schema.String, message: Schema.String },
    ExpiredToast: {},
});

export type AppMessage = typeof AppMessage.Type;

export const AppProps = Schema.Struct({ route: AppRoute });

export type AppProps = typeof AppProps.Type;

export const AppModel = Schema.Struct({
    route: AppRoute,
    /** Counts navigations, so each one mounts a fresh page that loads its data again. */
    visit: Schema.Finite,
    /** Whether the page being shown returns to the history entry's saved scroll position. */
    restoring: Schema.Boolean,
    /** Whether the page is loading its data, which it scrolls to once loaded. */
    loading: Schema.Boolean,
    /** What the page shows, which sets the server's response status. */
    status: PageStatus,
    toast: Schema.NullOr(Schema.String),
    announcement: Schema.String,
    /** Hearts outlive the page that sent them, so the root holds them. */
    hearts: Hearts,
});

export type AppModel = typeof AppModel.Type;

/** Hearts a photo. The root runs it, so a heart in flight survives a navigation. */
export class HeartPhoto extends Command.Service<HeartPhoto>()("hearts/HeartPhoto", {
    args: { key: Schema.String },
    success: AppMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* CatsApi;

            return ({ key }) =>
                api.heart({ key }).pipe(
                    Effect.match({
                        onSuccess: (result) =>
                            AppMessage.SucceededHeartPhoto({
                                key: result.key,
                                likes: result.likes,
                            }),
                        onFailure: (failure) =>
                            AppMessage.FailedHeartPhoto({
                                key,
                                message: failureMessage(failure),
                                uncertain: isUncertain(failure),
                            }),
                    }),
                );
        }),
    );
}

/** Reads the visitor's stored heart back; a failed read leaves nothing proven. */
export class ReadHeart extends Command.Service<ReadHeart>()("hearts/ReadHeart", {
    args: { key: Schema.String, message: Schema.String },
    success: AppMessage,
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const api = yield* CatsApi;

            return ({ key, message }) =>
                Option.match(decodeCatPhotoKey(key), {
                    onNone: () => Effect.succeed(AppMessage.FailedReadHeart({ key, message })),
                    onSome: (managed) =>
                        api.photo(photoIdOf(managed)).pipe(
                            Effect.match({
                                onSuccess: ({ photo }) =>
                                    AppMessage.SucceededReadHeart({
                                        key,
                                        hearted: photo.hearted,
                                        likes: photo.likes,
                                        message,
                                    }),
                                onFailure: () => AppMessage.FailedReadHeart({ key, message }),
                            }),
                        ),
                });
        }),
    );
}

/** Scrolls the window once a page shows what it loaded. */
export class RestoreScroll extends Command.Service<RestoreScroll>()("scroll/RestoreScroll", {
    args: { target: ScrollTarget },
}) {
    static readonly layer = this.toLayer(
        Effect.gen(function* () {
            const memory = yield* ScrollMemory;

            return ({ target }) => memory.restore(target);
        }),
    );
}

/** Starts a pushed history entry at the top in memory while its page loads, without scrolling. */
export class EnterEntry extends Command.Service<EnterEntry>()("scroll/EnterEntry") {
    static readonly layer = this.toLayer(Effect.map(ScrollMemory, (memory) => () => memory.enter));
}

const shownTarget = (restoring: boolean) => (restoring ? "Saved" : "Top");

/** A route that loads nothing shows at once; the 404 route shows the 404 page. */
const routeStatus = (route: AppRoute): PageStatus =>
    Predicate.isTagged(route, "NotFound") ? "Missing" : "Loading";

const NavLink = (h: Html.H<AppMessage>, href: string, label: string, active: boolean) =>
    h.a
        .attrs({
            "aria-current": active ? "page" : undefined,
            class: `${FOCUS} ${active ? "text-ink underline underline-offset-4" : "text-pass hover:text-ink"}`,
            href,
        })
        .children(label);

const SiteHeader = (h: Html.H<AppMessage>, route: AppRoute) =>
    h.header
        .class("mx-auto flex w-full max-w-lg shrink-0 items-center justify-between px-4 pt-4")
        .children(
            h.a
                .attrs({
                    "aria-label": "Jake's Cats — home",
                    class: `flex items-center ${FOCUS}`,
                    href: AppRoute.Home.href(),
                })
                .children(
                    h.img.attrs({
                        class: "size-7 rounded-md",
                        src: SITE_MARK_URL,
                        alt: "",
                        style: "image-rendering: pixelated",
                    }),
                ),
            h.nav
                .attrs({
                    "aria-label": "Site",
                    class: "flex items-center gap-4 text-sm font-medium",
                })
                .children(
                    NavLink(h, AppRoute.Home.href(), "Deck", Predicate.isTagged(route, "Home")),
                    NavLink(h, AppRoute.Top.href(), "Top cats", Predicate.isTagged(route, "Top")),
                ),
        );

const Toast = (h: Html.H<AppMessage>, toast: string) =>
    h.div
        .class(
            "pointer-events-none fixed inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-50 flex justify-center px-4",
        )
        .children(
            h.p
                .attrs({
                    role: "status",
                    "aria-live": "polite",
                    class: "cat-toast bg-ink text-cream rounded-full px-4 py-2 text-sm font-medium shadow-lg",
                })
                .children(toast),
        );

const SiteFooter = (h: Html.H<AppMessage>) =>
    h.footer.class("border-line mt-auto border-t").children(
        h.p.class("text-pass mx-auto w-full max-w-lg px-4 py-6 text-center text-xs").children(
            "A corner of ",
            h.a
                .attrs({
                    class: `text-ink hover:text-heart-ink underline underline-offset-4 transition-colors ${FOCUS}`,
                    href: "https://www.artisann.dev",
                    target: "_blank",
                    rel: "noreferrer",
                })
                .children("artisann.dev"),
        ),
    );

const pageEvents = {
    Loaded: ({ status }: { readonly status: PageStatus }) => AppMessage.LoadedPage({ status }),
    Retried: () => AppMessage.RetriedPage(),
    RequestedHeart: ({ photo }: { readonly photo: DeckPhoto }) =>
        AppMessage.RequestedHeart({ photo }),
    Counted: ({ key, likes }: { readonly key: string; readonly likes: number }) =>
        AppMessage.CountedPhoto({ key, likes }),
};

const AppDef = Html.component({
    name: "App",
    props: AppProps,
    model: AppModel,
    message: AppMessage,
    // Pages load their data again on every navigation, so history keeps nothing.
    restore: false,
});

/** Drops a pending heart with the reason in the toast. */
const dropped = (
    $: { readonly model: AppModel },
    key: string,
    message: string,
    observed: Option.Option<number>,
) =>
    Option.match(dropHeart($.model.hearts, key, observed), {
        onNone: () => $.model,
        onSome: (hearts) => ({ ...$.model, hearts, toast: message }),
    });

/** Records a pending heart the server stored, and announces the count. */
const confirmed = ($: { readonly model: AppModel }, key: string, likes: number) =>
    Option.match(confirmHeart($.model.hearts, key, likes), {
        onNone: () => $.model,
        onSome: ([hearts, stored]) => ({
            ...$.model,
            hearts,
            announcement: heartedAnnouncement(stored),
        }),
    });

export const AppNoDeps = AppDef.make({
    init: ($) =>
        $.set({
            route: $.props.route,
            visit: 0,
            restoring: false,
            loading: false,
            status: routeStatus($.props.route),
            toast: null,
            announcement: "",
            hearts: {},
        }).run(RestoreScroll.make({ target: "Initial" })),
    update: {
        ChangedRoute: ($, { route, restoring }) => {
            const loads = !Predicate.isTagged(route, "NotFound");

            const next = $.evolve({
                route,
                restoring,
                visit: (visit) => visit + 1,
                loading: loads,
                status: routeStatus(route),
                toast: null,
            });

            // A page that loads nothing shows what it will show at once. One that loads claims its
            // new entry's saved position now, in case the user leaves before it shows.
            if (!loads) return next.run(RestoreScroll.make({ target: shownTarget(restoring) }));

            return restoring ? next : next.run(EnterEntry.make());
        },
        LoadedPage: ($, { status }) =>
            $.model.loading
                ? $.evolve({ loading: false, status }).run(
                      RestoreScroll.make({ target: shownTarget($.model.restoring) }),
                  )
                : // The page the server rendered, or the browser adopted, scrolls no more.
                  $.evolve({ status }),
        RetriedPage: ($) => $.evolve({ loading: true, status: "Loading" }),
        RequestedHeart: ($, { photo }) =>
            Option.match(requestHeart($.model.hearts, photo), {
                onNone: () => $.model,
                onSome: (hearts) => $.evolve({ hearts }).run(HeartPhoto.make({ key: photo.key })),
            }),
        CountedPhoto: ($, { key, likes }) =>
            $.evolve({ hearts: (hearts) => countHeart(hearts, key, likes) }),
        RefusedPhotoPage: ($, { message }) => $.evolve({ toast: message }),
        SucceededHeartPhoto: ($, { key, likes }) => confirmed($, key, likes),
        FailedHeartPhoto: ($, { key, message, uncertain }) => {
            if (!isPending($.model.hearts, key)) return $.model;

            // The heart may already be stored: keep it pending until the read-back decides.
            return uncertain
                ? $.run(ReadHeart.make({ key, message }))
                : dropped($, key, message, Option.none());
        },
        SucceededReadHeart: ($, { key, hearted, likes, message }) =>
            hearted ? confirmed($, key, likes) : dropped($, key, message, Option.some(likes)),
        FailedReadHeart: ($, { key, message }) => dropped($, key, message, Option.none()),
        ExpiredToast: ($) => $.evolve({ toast: null }),
    },
    subscriptions: ({ model }) => [
        Router.subscription(AppRoute, model.route, (route, location) =>
            AppMessage.ChangedRoute({ route, restoring: location.action === "pop" }),
        ),
        model.toast !== null &&
            Subscription.make("toast", model.toast, () =>
                Stream.fromEffect(
                    Effect.sleep("3200 millis").pipe(Effect.as(AppMessage.ExpiredToast())),
                ),
            ),
        !model.loading &&
            Subscription.make(
                "scroll",
                Stream.unwrap(ScrollMemory.useSync((memory) => memory.track)),
            ),
    ],
    head: () => [
        HtmlHead.lang("en"),
        HtmlHead.link({ rel: "icon", type: "image/webp", href: SITE_MARK_URL }),
    ],
    view: (h, model) =>
        h.div
            .attrs({
                class: "bg-cream text-ink flex min-h-dvh flex-col antialiased",
                id: "cats-app",
            })
            .children(
                SiteHeader(h, model.route),
                AppRoute.match(model.route, {
                    Home: () =>
                        HomePage(h, {
                            key: String(model.visit),
                            props: {
                                visit: model.visit,
                                hearts: model.hearts,
                                announcement: model.announcement,
                            },
                            onEmit: pageEvents,
                        }),
                    Top: () =>
                        TopPage(h, {
                            key: String(model.visit),
                            props: { visit: model.visit, hearts: model.hearts },
                            onEmit: { Loaded: pageEvents.Loaded, Retried: pageEvents.Retried },
                        }),
                    Photo: (route) =>
                        PhotoPage(h, {
                            key: String(model.visit),
                            props: {
                                id: route.params.id,
                                visit: model.visit,
                                hearts: model.hearts,
                                announcement: model.announcement,
                            },
                            onEmit: {
                                ...pageEvents,
                                Refused: ({ message }) => AppMessage.RefusedPhotoPage({ message }),
                            },
                        }),
                    NotFound: (route) =>
                        NotFoundPage(h, {
                            key: String(model.visit),
                            props: { path: AppRoute.printPath(route) },
                        }),
                }),
                model.toast !== null && Toast(h, model.toast),
                SiteFooter(h),
            ),
});

export const App = AppNoDeps.pipe(
    Component.provide(
        Layer.mergeAll(
            HeartPhoto.layer.pipe(Layer.provide(CatsApi.layer)),
            ReadHeart.layer.pipe(Layer.provide(CatsApi.layer)),
            CommentWriter.layer.pipe(Layer.provide(CatsApi.layer)),
            RestoreScroll.layer,
            EnterEntry.layer,
            PhotoCountsFeed.layer,
        ).pipe(Layer.provideMerge(ScrollMemory.layer)),
    ),
);
