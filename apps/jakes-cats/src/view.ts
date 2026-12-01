import type { Html } from "@effect/ui/html";
import { Mount } from "@effect/ui";
import * as Match from "effect/Match";
import { AppMessage, currentPhoto, type AppModel } from "./app-state.ts";
import { MAX_COMMENT_LENGTH, SITE_MARK_URL, photoPagePath, type DeckPhoto } from "./contracts.ts";
import { DeckGestures } from "./components/deck-motion.ts";
import { relativeTime } from "./components/relative-time.ts";

type H = Html.H<AppMessage>;

const MAIN = "mx-auto flex w-full max-w-lg flex-1 flex-col gap-6 px-4 py-6";
const FOCUS =
    "focus-visible:ring-ink rounded-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden";
const ACTION =
    "bg-heart focus-visible:ring-ink focus-visible:ring-offset-cream self-start rounded-full px-5 py-2.5 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden";

const HeartButton = (h: H, photo: DeckPhoto, swipe: boolean) =>
    h.span.class("relative inline-flex").children(
        h.button
            .attrs({
                type: "button",
                "aria-label": photo.hearted ? "Hearted" : "Heart this cat",
                class: "cat-action bg-heart focus-visible:ring-ink focus-visible:ring-offset-cream flex size-14 items-center justify-center rounded-full text-white shadow-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-60",
            })
            .disabled(photo.hearted)
            .on(
                "click",
                swipe
                    ? AppMessage.RequestedSwipe({ direction: "right" })
                    : AppMessage.ClickedHeart(),
            )
            .children(
                h.svg
                    .attrs({
                        viewBox: "0 0 24 24",
                        fill: photo.hearted ? "currentColor" : "none",
                        stroke: "currentColor",
                        "stroke-width": "2.2",
                        "stroke-linecap": "round",
                        "stroke-linejoin": "round",
                        "aria-hidden": "true",
                        class: "size-6",
                    })
                    .children(
                        h.path.attr(
                            "d",
                            "M12 20.5S3.5 15 3.5 9.6A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8.5 2.6c0 5.4-8.5 10.9-8.5 10.9Z",
                        ),
                    ),
            ),
        photo.hearted &&
            h.span
                .class(
                    "text-pass absolute top-full left-1/2 mt-1 -translate-x-1/2 text-xs whitespace-nowrap",
                )
                .children("Hearted"),
    );

const HeartCount = (h: H, likes: number) =>
    h.span
        .class(
            "inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-3 py-1 text-sm font-semibold text-white backdrop-blur-sm",
        )
        .children(
            h.span.attrs({ "aria-hidden": "true", class: "text-heart" }).children("♥"),
            // Keyed by the count, so each new count replays the pop animation.
            h.span.key(String(likes)).class("heart-number tabular-nums").children(String(likes)),
            h.span.class("sr-only").children(likes === 1 ? "heart" : "hearts"),
        );

const CardFace = (h: H, model: AppModel, photo: DeckPhoto, eager: boolean) =>
    model.failedImages.includes(photo.key)
        ? h.div
              .class("bg-card text-pass flex size-full items-center justify-center")
              .children(h.p.class("text-sm").children("Photo unavailable"))
        : h.img
              .attrs({
                  src: photo.url,
                  alt: "A cat",
                  loading: eager ? "eager" : "lazy",
                  decoding: "async",
                  draggable: "false",
                  class: "size-full object-cover select-none",
              })
              .on("error", AppMessage.FailedImage({ key: photo.key }));

const Stamp = (h: H, stamp: "like" | "skip") =>
    h.span
        .attrs({
            "data-stamp": stamp,
            "aria-hidden": "true",
            style: `opacity: 0; transform: rotate(${stamp === "like" ? "12deg" : "-12deg"})`,
            class:
                stamp === "like"
                    ? "border-heart text-heart pointer-events-none absolute top-5 left-4 rounded-lg border-4 px-3 py-1 text-4xl font-black tracking-widest uppercase"
                    : "border-pass text-pass pointer-events-none absolute top-5 right-4 rounded-lg border-4 px-3 py-1 text-4xl font-black tracking-widest uppercase",
        })
        .children(stamp === "like" ? "LIKE" : "SKIP");

const Deck = (h: H, model: AppModel, photo: DeckPhoto) => {
    const next =
        model.page.photos.length < 2
            ? undefined
            : model.page.photos[(model.index + 1) % model.page.photos.length];
    const path = photoPagePath(photo.key);
    return h.div
        .attrs({
            role: "group",
            "aria-label": "Cat photo deck",
            class: "relative aspect-4/5 max-h-full w-full max-w-md",
        })
        .children(
            next !== undefined &&
                h.div
                    .key(`next-${next.key}-${model.index}`)
                    .attrs({
                        "data-deck-next": "",
                        "aria-hidden": "true",
                        class: "border-line bg-card absolute inset-0 scale-95 overflow-hidden rounded-3xl border",
                    })
                    .children(CardFace(h, model, next, false)),
            h.div
                .key(`current-${photo.key}-${model.index}`)
                .attrs({
                    "data-deck-current": "",
                    class: "border-line bg-card absolute inset-0 cursor-grab touch-pan-y overflow-hidden rounded-3xl border shadow-xl active:cursor-grabbing",
                    style: "will-change: transform",
                })
                .onMount(
                    DeckGestures().pipe(
                        Mount.map((direction) => AppMessage.RequestedSwipe({ direction })),
                    ),
                )
                .children(
                    CardFace(h, model, photo, true),
                    h.div.class(
                        "pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-linear-to-t from-black/60 to-transparent",
                    ),
                    h.div
                        .class("pointer-events-none absolute bottom-3 left-3")
                        .children(HeartCount(h, photo.likes)),
                    path !== null &&
                        h.a
                            .attrs({
                                href: path,
                                class: "bg-card/90 text-ink focus-visible:ring-heart absolute right-3 bottom-3 rounded-full px-3 py-1 text-sm font-semibold focus-visible:ring-2 focus-visible:outline-hidden",
                            })
                            .children("Comments"),
                    Stamp(h, "like"),
                    Stamp(h, "skip"),
                ),
        );
};

const Panel = (h: H, title: string, body: string, retry: boolean) =>
    h.div
        .class(
            "border-line bg-card flex w-full max-w-md flex-col items-center gap-3 rounded-3xl border px-6 py-10 text-center",
        )
        .children(
            h.h2.class("font-display text-ink text-xl font-bold").children(title),
            h.p.class("text-pass text-sm").children(body),
            retry &&
                h.button
                    .attrs({ type: "button", class: `${ACTION} self-center` })
                    .on("click", AppMessage.ClickedRetry())
                    .children("Try again"),
        );

const Announcement = (h: H, model: AppModel) =>
    h.p
        .attrs({ "aria-live": "polite", "aria-atomic": "true", class: "sr-only" })
        .children(model.announcement);

const HomePage = (h: H, model: AppModel) => {
    const photo = currentPhoto(model);
    return h.main.class(`${MAIN} min-h-0`).children(
        h.section
            .attrs({
                "aria-label": "Cat photo deck",
                class: "flex items-start justify-center pt-2",
            })
            .children(
                Match.value(model.page.phase).pipe(
                    Match.when("Loading", () =>
                        h.div.attrs({
                            "aria-hidden": "true",
                            class: "border-line bg-card animate-pulse motion-reduce:animate-none relative aspect-4/5 max-h-full w-full max-w-md rounded-3xl border",
                        }),
                    ),
                    Match.when("Failed", () =>
                        Panel(h, "Cats are napping", "Try again in a moment.", true),
                    ),
                    Match.orElse(() =>
                        photo === undefined
                            ? Panel(h, "No cats yet.", "Jake is on it. Check back soon.", false)
                            : Deck(h, model, photo),
                    ),
                ),
            ),
        h.div.class("flex h-16 shrink-0 items-center justify-center").children(
            photo !== undefined &&
                h.div.class("flex items-center justify-center gap-6").children(
                    h.button
                        .attrs({
                            type: "button",
                            "aria-label": "Skip this cat",
                            class: "cat-action border-line bg-card text-pass hover:border-pass focus-visible:ring-ink focus-visible:ring-offset-cream flex size-14 items-center justify-center rounded-full border shadow-sm transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden",
                        })
                        .on("click", AppMessage.RequestedSwipe({ direction: "left" }))
                        .children(
                            h.svg
                                .attrs({
                                    viewBox: "0 0 24 24",
                                    fill: "none",
                                    stroke: "currentColor",
                                    "stroke-width": "2.4",
                                    "stroke-linecap": "round",
                                    "stroke-linejoin": "round",
                                    "aria-hidden": "true",
                                    class: "size-6",
                                })
                                .children(
                                    h.path.attr("d", "M5 6l6 6-6 6"),
                                    h.path.attr("d", "M13 6l6 6-6 6"),
                                ),
                        ),
                    HeartButton(h, photo, true),
                ),
        ),
        Announcement(h, model),
    );
};

const LeaderboardRow = (h: H, entry: AppModel["page"]["entries"][number]) => {
    const path = photoPagePath(entry.photo.key);
    return (
        path !== null &&
        h.li.key(entry.photo.key).children(
            h.a
                .attrs({
                    href: path,
                    class: "border-line bg-card hover:border-pass focus-visible:ring-ink flex items-center gap-3 rounded-2xl border p-3 transition-colors focus-visible:ring-2 focus-visible:outline-hidden",
                })
                .children(
                    h.span
                        .class(
                            "text-pass w-6 shrink-0 text-right text-sm font-semibold tabular-nums",
                        )
                        .children(String(entry.rank)),
                    h.img.attrs({
                        src: entry.photo.url,
                        alt: "A cat",
                        width: "96",
                        height: "96",
                        loading: "lazy",
                        decoding: "async",
                        class: "size-24 shrink-0 rounded-xl object-cover",
                    }),
                    h.span
                        .class("text-ink text-sm font-semibold tabular-nums")
                        .children(`♥ ${entry.photo.likes}`),
                ),
        )
    );
};

const TopPage = (h: H, model: AppModel) =>
    h.main.class("mx-auto flex w-full max-w-lg flex-1 flex-col gap-4 px-4 py-6").children(
        h.h1.class("font-display text-ink text-2xl font-bold tracking-tight").children("Top cats"),
        Match.value(model.page.phase).pipe(
            Match.when("Loading", () =>
                h.p.class("text-pass text-sm").children("Counting hearts…"),
            ),
            Match.when("Failed", () =>
                h.div
                    .class("flex flex-col gap-4")
                    .children(
                        h.p
                            .class("text-pass text-sm")
                            .children("The leaderboard is napping. Try again in a moment."),
                        h.button
                            .attrs({ type: "button", class: ACTION })
                            .on("click", AppMessage.ClickedRetry())
                            .children("Try again"),
                    ),
            ),
            Match.orElse(() =>
                model.page.entries.length === 0
                    ? h.p.class("text-pass text-sm").children(
                          "No hearts yet — ",
                          h.a
                              .attrs({
                                  href: "/",
                                  class: "text-ink underline underline-offset-4",
                              })
                              .children("go swipe"),
                          ".",
                      )
                    : h.ol
                          .class("flex flex-col gap-2")
                          .children(model.page.entries.map((entry) => LeaderboardRow(h, entry))),
            ),
        ),
    );

const NotFoundPage = (h: H) =>
    h.main
        .class(
            "mx-auto flex w-full max-w-lg flex-1 flex-col items-center gap-3 px-4 py-16 text-center",
        )
        .children(
            h.h1
                .class("font-display text-ink text-2xl font-bold")
                .children("That cat wandered off."),
            h.a
                .attrs({
                    href: "/",
                    class: `text-ink text-sm underline underline-offset-4 ${FOCUS}`,
                })
                .children("Back to the deck"),
        );

const CommentForm = (h: H, model: AppModel) =>
    h.form
        .class("flex flex-col gap-2")
        .on("submit", AppMessage.SubmittedComment())
        .children(
            h.label.attrs({ class: "sr-only", for: "comment-body" }).children("Add a comment"),
            h.textarea
                .attrs({
                    class: "border-line bg-card text-ink placeholder:text-pass focus-visible:ring-ink resize-none rounded-2xl border px-3 py-2 text-sm focus-visible:ring-2 focus-visible:outline-hidden",
                    id: "comment-body",
                    maxlength: String(MAX_COMMENT_LENGTH),
                    rows: "3",
                    placeholder: "Say something nice about this cat",
                })
                .value(model.draft)
                .on("input", ({ value }) => AppMessage.UpdatedCommentDraft({ body: value })),
            h.div.class("flex items-center justify-between gap-3").children(
                h.span
                    .class("text-pass text-xs tabular-nums")
                    .children(`${model.draft.length} / ${MAX_COMMENT_LENGTH}`),
                h.button
                    .attrs({
                        class: "bg-heart focus-visible:ring-ink focus-visible:ring-offset-cream rounded-full px-4 py-2 text-sm font-semibold text-white focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-60",
                        type: "submit",
                    })
                    .disabled(model.sending || model.draft.trim().length === 0)
                    .children(model.sending ? "Posting…" : "Post comment"),
            ),
        );

const PhotoPage = (h: H, model: AppModel) => {
    const detail = model.page.detail;
    if (model.page.phase === "Loading")
        return h.main
            .class(`${MAIN} py-16 text-center`)
            .children(h.p.class("text-pass text-sm").children("Fetching a cat…"));
    if (model.page.phase === "Failed")
        return h.main
            .class(MAIN)
            .children(Panel(h, "Cats are napping", "Try again in a moment.", true));
    if (detail === null) return NotFoundPage(h);
    const photo = detail.photo;
    return h.main.class(MAIN).children(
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
                  .on("error", AppMessage.FailedImage({ key: photo.key })),
        h.div
            .class("flex items-center justify-between gap-4")
            .children(HeartCount(h, photo.likes), HeartButton(h, photo, false)),
        Announcement(h, model),
        h.section.attrs({ "aria-label": "Comments", class: "flex flex-col gap-4" }).children(
            h.h2.class("font-display text-ink text-xl font-bold").children("Comments"),
            CommentForm(h, model),
            detail.comments.length === 0
                ? h.p.class("text-pass text-sm").children("No comments yet.")
                : h.ul.attrs({ "aria-label": "Comments", class: "flex flex-col gap-3" }).children(
                      detail.comments.map((comment) =>
                          h.li
                              .key(String(comment.id))
                              .class("border-line bg-card rounded-2xl border px-3 py-2")
                              .children(
                                  h.p
                                      .class("text-pass flex items-center gap-2 text-xs")
                                      .children(
                                          h.span
                                              .class("text-ink font-semibold")
                                              .children(comment.mine ? "You" : "Anonymous"),
                                          h.time
                                              .attr("datetime", comment.createdAt)
                                              .children(
                                                  relativeTime(comment.createdAt, model.page.now),
                                              ),
                                      ),
                                  h.p
                                      .class(
                                          "text-ink mt-1 text-sm wrap-break-word whitespace-pre-wrap",
                                      )
                                      .children(comment.body),
                              ),
                      ),
                  ),
        ),
    );
};

const NavLink = (h: H, href: string, label: string, active: boolean) =>
    h.a
        .attrs({
            "aria-current": active ? "page" : undefined,
            class: `${FOCUS} ${active ? "text-ink underline underline-offset-4" : "text-pass hover:text-ink"}`,
            href,
        })
        .children(label);

export const AppView = (h: H, model: AppModel) => {
    const kind = model.page.kind;
    return h.div
        .attrs({
            class: "bg-cream text-ink flex min-h-dvh flex-col antialiased",
            id: "cats-app",
        })
        .children(
            h.header
                .class(
                    "mx-auto flex w-full max-w-lg shrink-0 items-center justify-between px-4 pt-4",
                )
                .children(
                    h.a
                        .attrs({
                            "aria-label": "Jake's Cats — home",
                            class: `flex items-center ${FOCUS}`,
                            href: "/",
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
                            NavLink(h, "/", "Deck", kind === "Home"),
                            NavLink(h, "/top", "Top cats", kind === "Top"),
                        ),
                ),
            Match.value(kind).pipe(
                Match.when("Home", () => HomePage(h, model)),
                Match.when("Top", () => TopPage(h, model)),
                Match.when("Photo", () => PhotoPage(h, model)),
                Match.orElse(() => NotFoundPage(h)),
            ),
            model.toast !== null &&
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
                            .children(model.toast),
                    ),
            h.footer.class("border-line mt-auto border-t").children(
                h.p
                    .class("text-pass mx-auto w-full max-w-lg px-4 py-6 text-center text-xs")
                    .children(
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
            ),
        );
};
