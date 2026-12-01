import { CatsApi } from "@artisann-port/cats-domain/cats.api";
import * as DomainFoldkit from "@alchemy.run/domain/Foldkit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as HttpClient from "effect/http/HttpClient";
import { Navigation, Subscription, Url, type Command, type Update } from "foldkit";
import { catsHttp } from "./api.ts";
import {
    currentPhoto,
    emptyPage,
    Message,
    type Flags,
    type Model,
    type Page,
} from "./app-state.ts";
import { MAX_COMMENTS_PER_PHOTO, photoIdFromKey, type DeckPhoto } from "./contracts.ts";
import type { SwipeDirection } from "./components/deck-config.ts";
import { exitCard } from "./components/deck-motion.ts";
import { isInteractiveTarget } from "./components/dom.ts";
import { failureMessage } from "./components/toast-message.ts";
import { loadPage, pageFailure } from "./page.ts";
import { restoreScroll, rememberScroll, readScroll, trackScroll } from "./scroll.ts";
import { syncSocialMetadata } from "./metadata.ts";

export { Flags, Model } from "./app-state.ts";

export { view } from "./view.ts";

type CatsResources = Effect.Services<typeof CatsApi.Client>;

type AppUpdate = Update.Return<Model, Message, HttpClient.HttpClient>;

export const init = (flags: Flags): AppUpdate => ({
    model: {
        page: flags,
        index: 0,
        generation: 0,
        scroll: 0,
        busy: false,
        draft: "",
        sending: false,
        toast: null,
        announcement: "",
        failedImages: [],
        pendingHearts: {},
    },
    commands: [
        { name: "RestoreInitialScroll", effect: Effect.suspend(() => restoreScroll(readScroll())) },
    ],
});

const mapPhotos = (page: Page, f: (photo: DeckPhoto) => DeckPhoto): Page => ({
    ...page,
    photos: page.photos.map(f),
    entries: page.entries.map((entry) => ({ ...entry, photo: f(entry.photo) })),
    detail: page.detail === null ? null : { ...page.detail, photo: f(page.detail.photo) },
});

const heart = (model: Model, photo: DeckPhoto): AppUpdate => {
    if (photo.hearted || model.pendingHearts[photo.key] !== undefined) return { model };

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
        commands: [
            {
                name: "HeartPhoto",
                effect: catsHttp.heart({ key: photo.key }).pipe(
                    Effect.match({
                        onSuccess: (result) =>
                            Message.HeartSucceeded({ key: result.key, likes: result.likes }),
                        onFailure: (error) =>
                            Message.HeartFailed({
                                key: photo.key,
                                message: failureMessage(error),
                                uncertain: error.status === 0 || error.status >= 500,
                                observedLikes: null,
                            }),
                    }),
                ),
            },
        ],
    };
};

/** Read the visitor's stored heart back; a failed read leaves nothing proven. */
const reconcileHeart = (
    key: string,
    message: string,
): Command.Command<Message, never, HttpClient.HttpClient> => {
    const unresolved = Message.HeartFailed({
        key,
        message,
        uncertain: false,
        observedLikes: null,
    });

    return {
        name: "ReconcileHeart",
        effect: Option.match(photoIdFromKey(key), {
            onNone: () => Effect.succeed(unresolved),
            onSome: (id) =>
                catsHttp.photo(id).pipe(
                    Effect.match({
                        onSuccess: ({ photo }) =>
                            Message.HeartReconciled({
                                key,
                                hearted: photo.hearted,
                                likes: photo.likes,
                                message,
                            }),
                        onFailure: () => unresolved,
                    }),
                ),
        }),
    };
};

const fetchPage = (
    path: string,
    generation: number,
): Command.Command<Message, never, HttpClient.HttpClient> => ({
    name: "LoadPage",
    effect: Effect.gen(function* () {
        const now = yield* Effect.clockWith((clock) =>
            Effect.succeed(clock.currentTimeMillisUnsafe()),
        );

        const page = yield* loadPage(path, now, { origin: "" }).pipe(
            Effect.catch(() => Effect.succeed(pageFailure(path, now))),
        );

        return Message.PageLoaded({ generation, page });
    }),
});

export const update = (model: Model, message: Message): AppUpdate =>
    Message.match(message, {
        RequestedSwipe: ({ direction }): AppUpdate => {
            const photo = currentPhoto(model);

            if (model.page.kind !== "Home" || model.busy || photo === undefined) return { model };

            return {
                model: { ...model, busy: true },
                commands: [
                    {
                        name: "ExitCard",
                        effect: exitCard(direction, model.generation, model.index),
                    },
                ],
            };
        },
        Swiped: ({ direction, generation, turn }): AppUpdate => {
            if (
                !model.busy ||
                model.page.kind !== "Home" ||
                generation !== model.generation ||
                turn !== model.index
            )
                return { model };
            const photo = currentPhoto(model);

            if (photo === undefined) return { model: { ...model, busy: false } };
            const result = direction === "right" ? heart(model, photo) : { model };

            return {
                ...result,
                model: { ...result.model, busy: false, index: model.index + 1 },
            };
        },
        Heart: (): AppUpdate => {
            const photo = currentPhoto(model);

            return photo === undefined ? { model } : heart(model, photo);
        },
        HeartSucceeded: (succeeded): AppUpdate => {
            const pending = model.pendingHearts[succeeded.key];

            if (pending === undefined || pending.settled) return { model };
            const pendingHearts = { ...model.pendingHearts };
            const likes = Math.max(succeeded.likes, pending.latest ?? 0);

            if (model.page.phase === "Loading")
                pendingHearts[succeeded.key] = { ...pending, latest: likes, settled: true };
            else delete pendingHearts[succeeded.key];

            return {
                model: {
                    ...model,
                    pendingHearts,
                    announcement: `Hearted. ${likes} ${likes === 1 ? "heart" : "hearts"} so far.`,
                    page: mapPhotos(model.page, (photo) =>
                        photo.key === succeeded.key ? { ...photo, likes, hearted: true } : photo,
                    ),
                },
            };
        },
        HeartFailed: (failed): AppUpdate => {
            const pending = model.pendingHearts[failed.key];

            if (pending === undefined) return { model };

            // The heart may already be stored: keep it pending until the read-back decides.
            if (failed.uncertain)
                return { model, commands: [reconcileHeart(failed.key, failed.message)] };
            const pendingHearts = { ...model.pendingHearts };
            delete pendingHearts[failed.key];

            return {
                model: {
                    ...model,
                    pendingHearts,
                    toast: failed.message,
                    page: mapPhotos(model.page, (photo) =>
                        photo.key === failed.key
                            ? {
                                  ...photo,
                                  // Hearts are append-only: keep the newest count observed.
                                  likes: Math.max(
                                      pending.latest ?? pending.before.likes,
                                      failed.observedLikes ?? 0,
                                  ),
                                  hearted: false,
                              }
                            : photo,
                    ),
                },
            };
        },
        HeartReconciled: (reconciled): AppUpdate =>
            reconciled.hearted
                ? update(
                      model,
                      Message.HeartSucceeded({ key: reconciled.key, likes: reconciled.likes }),
                  )
                : update(
                      model,
                      Message.HeartFailed({
                          key: reconciled.key,
                          message: reconciled.message,
                          uncertain: false,
                          observedLikes: reconciled.likes,
                      }),
                  ),
        CountChanged: (changed): AppUpdate => {
            const pending = model.pendingHearts[changed.key];

            return {
                model: {
                    ...model,
                    pendingHearts:
                        pending === undefined
                            ? model.pendingHearts
                            : {
                                  ...model.pendingHearts,
                                  [changed.key]: { ...pending, latest: changed.likes },
                              },
                    // Hearts are append-only, so a late count can never lower the displayed one.
                    page: mapPhotos(model.page, (photo) =>
                        photo.key === changed.key
                            ? { ...photo, likes: Math.max(photo.likes, changed.likes) }
                            : photo,
                    ),
                },
            };
        },
        DraftChanged: ({ body }): AppUpdate => ({ model: { ...model, draft: body } }),
        PostComment: (): AppUpdate => {
            const photo = model.page.detail?.photo;

            if (photo === undefined || model.sending || model.draft.trim().length === 0)
                return { model };
            const submitted = model.draft;

            return {
                model: { ...model, sending: true },
                commands: [
                    {
                        name: "PostComment",
                        effect: catsHttp.comment({ key: photo.key, body: submitted.trim() }).pipe(
                            Effect.match({
                                onSuccess: ({ comment }) =>
                                    Message.CommentSucceeded({
                                        generation: model.generation,
                                        submitted,
                                        comment,
                                    }),
                                onFailure: (error) =>
                                    Message.CommentFailed({
                                        generation: model.generation,
                                        message: failureMessage(error),
                                    }),
                            }),
                        ),
                    },
                ],
            };
        },
        CommentSucceeded: (succeeded): AppUpdate => {
            if (succeeded.generation !== model.generation || model.page.detail === null)
                return { model };

            return {
                model: {
                    ...model,
                    sending: false,
                    draft: model.draft === succeeded.submitted ? "" : model.draft,
                    page: {
                        ...model.page,
                        detail: {
                            ...model.page.detail,
                            comments: [
                                succeeded.comment,
                                ...model.page.detail.comments.filter(
                                    (comment) => comment.id !== succeeded.comment.id,
                                ),
                            ].slice(0, MAX_COMMENTS_PER_PHOTO),
                        },
                    },
                },
            };
        },
        CommentFailed: (failed): AppUpdate =>
            failed.generation !== model.generation
                ? { model }
                : { model: { ...model, sending: false, toast: failed.message } },
        Retry: (): AppUpdate =>
            update(model, Message.LoadPage({ path: model.page.path, scroll: model.scroll })),
        Navigate: ({ href, external }): AppUpdate => ({
            model,
            commands: [
                {
                    name: "Navigate",
                    effect: (external
                        ? Navigation.load(href)
                        : rememberScroll.pipe(Effect.andThen(Navigation.pushUrl(href)))
                    ).pipe(Effect.as(Message.Noop())),
                },
            ],
        }),
        LoadPage: ({ path, scroll }): AppUpdate => {
            const generation = model.generation + 1;

            return {
                model: {
                    ...model,
                    generation,
                    scroll,
                    page: { ...emptyPage(path, model.page.now), phase: "Loading" },
                    index: 0,
                    busy: false,
                    draft: "",
                    sending: false,
                    toast: null,
                    failedImages: [],
                },
                commands: [fetchPage(path, generation)],
            };
        },
        PageLoaded: (loaded): AppUpdate => {
            if (loaded.generation !== model.generation) return { model };

            const page = mapPhotos(loaded.page, (photo) => {
                const pending = model.pendingHearts[photo.key];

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
                Object.entries(model.pendingHearts).filter(([, pending]) => !pending.settled),
            );

            return {
                model: { ...model, page, pendingHearts },
                commands: [
                    { name: "RestoreScroll", effect: restoreScroll(model.scroll) },
                    { name: "SyncSocialMetadata", effect: syncSocialMetadata(page) },
                ],
            };
        },
        ImageFailed: ({ key }): AppUpdate => ({
            model: { ...model, failedImages: [...model.failedImages, key] },
        }),
        DismissToast: (): AppUpdate => ({ model: { ...model, toast: null } }),
        Tick: ({ now }): AppUpdate => ({ model: { ...model, page: { ...model.page, now } } }),
        Noop: (): AppUpdate => ({ model }),
    });

const keyDirection = (key: string): Option.Option<SwipeDirection> => {
    if (key === "ArrowLeft") return Option.some("left");

    return key === "ArrowRight" || key === "Enter" ? Option.some("right") : Option.none();
};

const Counts = DomainFoldkit.make(CatsApi);

export const subscriptions = Subscription.make<Model, Message, CatsResources>()((entry) => ({
    counts: entry(
        { key: Schema.String, enabled: Schema.Boolean },
        {
            modelToDependencies: (model) => ({
                key: currentPhoto(model)?.key ?? "",
                enabled: model.page.phase === "Ready" && currentPhoto(model) !== undefined,
            }),
            dependenciesToStream: ({ key, enabled }) =>
                !enabled
                    ? Stream.empty
                    : Counts.PhotoCounts.watch<Model, Message>({
                          key: () => key,
                          toMessage: ({ state }) =>
                              Option.match(state, {
                                  onNone: () => Message.Noop(),
                                  onSome: ({ likes }) => Message.CountChanged({ key, likes }),
                              }),
                          onFailure: () => Message.Noop(),
                          onDefect: () => Message.Noop(),
                      }).dependenciesToStream({ key, isEnabled: true }),
        },
    ),
    keyboard: entry(
        { enabled: Schema.Boolean },
        {
            modelToDependencies: (model) => ({
                enabled: model.page.kind === "Home" && model.page.phase === "Ready",
            }),
            dependenciesToStream: ({ enabled }) =>
                enabled
                    ? Stream.callback<Message>((queue) =>
                          Effect.acquireRelease(
                              Effect.sync(() => {
                                  const handler = (event: KeyboardEvent) => {
                                      if (event.altKey || event.ctrlKey || event.metaKey) return;

                                      if (isInteractiveTarget(event.target)) return;

                                      const direction = keyDirection(event.key);

                                      if (Option.isNone(direction)) return;
                                      event.preventDefault();
                                      Queue.offerUnsafe(
                                          queue,
                                          Message.RequestedSwipe({ direction: direction.value }),
                                      );
                                  };

                                  document.addEventListener("keydown", handler);

                                  return handler;
                              }),
                              (handler) =>
                                  Effect.sync(() =>
                                      document.removeEventListener("keydown", handler),
                                  ),
                          ),
                      )
                    : Stream.empty,
        },
    ),
    toast: entry(
        { message: Schema.NullOr(Schema.String) },
        {
            modelToDependencies: (model) => ({ message: model.toast }),
            dependenciesToStream: ({ message }) =>
                message === null
                    ? Stream.empty
                    : Stream.fromEffect(
                          Effect.sleep("3200 millis").pipe(Effect.as(Message.DismissToast())),
                      ),
        },
    ),
    scroll: entry(
        { enabled: Schema.Boolean },
        {
            modelToDependencies: (model) => ({ enabled: model.page.phase !== "Loading" }),
            dependenciesToStream: ({ enabled }) => (enabled ? trackScroll : Stream.empty),
        },
    ),
    clock: Subscription.persistentEntry(
        Stream.tick("1 minute").pipe(
            Stream.mapEffect(() =>
                Effect.clockWith((clock) =>
                    Effect.succeed(Message.Tick({ now: clock.currentTimeMillisUnsafe() })),
                ),
            ),
        ),
    ),
}));

export const routing = {
    onUrlRequest: (request: Navigation.UrlRequest): Message =>
        Navigation.UrlRequest.match(request, {
            External: ({ href }) => Message.Navigate({ href, external: true }),
            Internal: ({ url }) => Message.Navigate({ href: Url.toString(url), external: false }),
        }),
    onUrlChange: (url: Url.Url): Message =>
        Message.LoadPage({ path: url.pathname, scroll: readScroll() }),
};
