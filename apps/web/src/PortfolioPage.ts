import { requireAssetPath } from "@artisann-port/assets/urls";
import { SiteContent } from "@artisann-port/portfolio-domain/content";
import { AssetImage } from "#components/AssetImage";
import { Card } from "#components/Card";
import { CARD_CONTENT, CARD_HEADER } from "#components/Classes";
import { Icon } from "#components/Icon";
import { TurnstileSiteKey } from "#domain/Challenge";
import { type ContentReading, currentContent } from "#domain/Content";
import { latestSuccess } from "#domain/LatestResult";
import { GetSiteContent } from "#queries/GetSiteContent";
import { WatchPublishedContent } from "#queries/WatchPublishedContent";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import {
    ArrowUpRight01Icon,
    BirthdayCakeIcon,
    BlueskyIcon,
    CatIcon,
    DiscordIcon,
    Dumbbell01Icon,
    GithubIcon,
    HeadphonesIcon,
    InstagramIcon,
    Link01Icon,
    Mail01Icon,
    Moon02Icon,
    NewTwitterIcon,
    Sun03Icon,
    TwitchIcon,
    YoutubeIcon,
} from "@hugeicons-pro/core-solid-rounded";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { PublishedContentFeed } from "./content/services/PublishedContentFeed.ts";
import { Gallery } from "./gallery/components/Gallery.ts";
import { Notes } from "./notes/components/Notes.ts";
import { NotesProvider, SubmitNote } from "./notes/components/NotesProvider.ts";
import { GithubWidget } from "./widgets/components/GithubWidget.ts";
import { MusicWidget } from "./widgets/components/MusicWidget.ts";
import { ProjectCarousel } from "./widgets/components/ProjectCarousel.ts";
import { StatusWidget } from "./widgets/components/StatusWidget.ts";
import { WeatherWidget } from "./widgets/components/WeatherWidget.ts";

const DOMAINS = [
    "editor.so",
    "fym.me",
    "jtw.lol",
    "kyros.gg",
    "leftover.app",
    "purio.me",
    "rate.cat",
    "twisted.to",
    "workflo.so",
];

const FACT_ICONS = {
    birthday: BirthdayCakeIcon,
    cats: CatIcon,
    music: HeadphonesIcon,
    fitness: Dumbbell01Icon,
};

const SOCIAL_ICONS = {
    github: GithubIcon,
    x: NewTwitterIcon,
    bluesky: BlueskyIcon,
    youtube: YoutubeIcon,
    twitch: TwitchIcon,
    instagram: InstagramIcon,
    discord: DiscordIcon,
    mail: Mail01Icon,
    link: Link01Icon,
};

const NAV_LINK = "flex h-11 items-center px-1.5 text-sm leading-[1.5] lg:h-auto lg:px-0";

const PROFILE = requireAssetPath("portfolio/profile-picture.jpg");

const PIXEL_CATS = requireAssetPath("portfolio/cats.webp");

export const Theme = Schema.Literals(["dark", "light"]);

export type Theme = typeof Theme.Type;

/** The browser chrome colour behind each theme, for `<meta name="theme-color">`. */
const THEME_COLORS: Record<Theme, string> = { dark: "#111214", light: "#F5F6F7" };

/**
 * The theme on the document, in the shape `index.html`'s pre-paint script reads and writes
 * before the page loads: a `dark` class on the root, the chrome colour, and a stored `theme`.
 */
const themeDocument = {
    read: (): Theme => (document.documentElement.classList.contains("dark") ? "dark" : "light"),
    show: (theme: Theme) => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        document
            .querySelector('meta[name="theme-color"]')
            ?.setAttribute("content", THEME_COLORS[theme]);
    },
    store: (theme: Theme) => localStorage.setItem("theme", theme),
};

export const PortfolioPageProps = Schema.Struct({
    /** The content the page was rendered with, shown until a newer reading arrives. */
    initialContent: SiteContent,
    /** The year the page was rendered in, shown until GitHub's snapshot names its own. */
    year: Schema.Finite,
    siteKey: TurnstileSiteKey,
    composerEnabled: Schema.Boolean,
});

export type PortfolioPageProps = typeof PortfolioPageProps.Type;

export const PortfolioPageModel = Schema.Struct({ theme: Theme });

export type PortfolioPageModel = typeof PortfolioPageModel.Type;

export const PortfolioPageMessage = UiSchema.TaggedEnum({
    ClickedThemeToggle: {},
    CompletedReadTheme: { theme: Theme },
    CompletedApplyTheme: { theme: Theme },
});

export type PortfolioPageMessage = typeof PortfolioPageMessage.Type;

/** Reads the theme the pre-paint script chose from the stored preference. */
export const ReadTheme = Command.make("ReadTheme", {}, () =>
    Effect.sync(() => PortfolioPageMessage.CompletedReadTheme({ theme: themeDocument.read() })),
);

/** Shows `theme` on the document, then stores it; a page that can't store it keeps it shown. */
export const ShowAndStoreTheme = Command.make(
    "ShowAndStoreTheme",
    { args: { theme: Theme } },
    ({ theme }) =>
        Effect.sync(() => themeDocument.show(theme)).pipe(
            Effect.andThen(Effect.try(() => themeDocument.store(theme))),
            Effect.catch((error) =>
                Effect.logWarning("The theme preference was not stored", { error: error._tag }),
            ),
            Effect.as(PortfolioPageMessage.CompletedApplyTheme({ theme })),
        ),
);

const PortfolioPageDef = Html.component({
    name: "PortfolioPage",
    props: PortfolioPageProps,
    model: PortfolioPageModel,
    message: PortfolioPageMessage,
    queries: {
        content: { query: GetSiteContent, args: () => ({}) },
        published: { query: WatchPublishedContent, args: () => ({}) },
    },
    // The page is static and its content arrives live, so history keeps nothing of it.
    restore: false,
});

const portfolioPageView = PortfolioPageDef.view((h, model) => {
    const readings: ReadonlyArray<ContentReading> = [
        ...Option.toArray(latestSuccess(h.queries.content)).map(({ value, timestamp }) => ({
            content: value,
            receivedAt: timestamp,
        })),
        ...Option.toArray(latestSuccess(h.queries.published)).map(({ value, timestamp }) => ({
            content: value.content,
            receivedAt: timestamp,
        })),
    ];

    const content = currentContent(h.props.initialContent, readings);
    const themeLabel = model.theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

    const page = h.div
        .attrs({ "data-portfolio-page": "", "data-design-node": "SGDDb" })
        .class(
            "mx-auto flex w-full max-w-360 flex-col gap-6 px-5 pt-6 pb-7 lg:gap-7 lg:px-16 lg:pt-9",
        )
        .children(
            h.a
                .attr("href", "#main-content")
                .class(
                    "fixed -top-20 left-5 z-20 rounded-xl bg-primary p-3 text-label text-primary-foreground focus:top-4",
                )
                .children("Skip to content"),
            h.header
                .attrs({ "data-portfolio-section": "site-navigation", "data-design-node": "OYWzR" })
                .class("flex h-12 items-center justify-between")
                .children(
                    h.a
                        .attrs({ href: "/", "aria-label": "Artisann home" })
                        .class(
                            "flex h-11 items-center text-wordmark font-normal tracking-[-0.02em] lg:h-auto",
                        )
                        .children("artisann."),
                    h.nav
                        .attr("aria-label", "Main navigation")
                        .class("flex items-center gap-1 lg:gap-8")
                        .children(
                            h.a
                                .attrs({ href: "/", "aria-current": "page" })
                                .class(`${NAV_LINK} text-primary`)
                                .children("Home"),
                            h.a
                                .attr("href", "https://jakes.cat")
                                .class(`${NAV_LINK} text-muted-foreground`)
                                .children("cats"),
                            h.a
                                .attr("href", "mailto:hello@artisann.dev")
                                .class(`${NAV_LINK} font-medium text-primary`)
                                .children("Say hello"),
                            h.button
                                .attr("type", "button")
                                .class(
                                    "inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground dark:hover:bg-muted/50 lg:size-4.5",
                                )
                                .attrs({ "aria-label": themeLabel, title: themeLabel })
                                .on("click", PortfolioPageMessage.ClickedThemeToggle())
                                .children(Icon(h, model.theme === "dark" ? Moon02Icon : Sun03Icon)),
                        ),
                ),
            h.main
                .attrs({
                    id: "main-content",
                    "data-portfolio-section": "page-grid",
                    "data-design-node": "rN8gr",
                })
                .class(
                    "flex min-w-0 flex-col gap-6 lg:grid lg:grid-cols-[304px_minmax(0,352fr)_minmax(240px,208fr)_minmax(0,400fr)] lg:gap-4",
                )
                .children(
                    h.aside
                        .attrs({
                            "aria-label": "About Artisann",
                            "data-portfolio-section": "sidebar",
                            "data-design-node": "uUTF6",
                        })
                        .class(
                            "flex min-w-0 flex-col gap-6 lg:col-start-1 lg:row-span-4 lg:row-start-1 lg:gap-8 lg:pt-2 lg:pr-8",
                        )
                        .children(
                            h.div
                                .attr("data-design-node", "HBGRh")
                                .class("size-19 shrink-0 overflow-hidden rounded-xl bg-muted")
                                .children(
                                    AssetImage(h, {
                                        asset: PROFILE,
                                        alt: "Artisann's profile picture",
                                        width: 76,
                                        className: "size-full object-cover",
                                        loading: "eager",
                                    }),
                                ),
                            h.div
                                .attr("data-design-node", "FIClU")
                                .class("flex flex-col gap-3")
                                .children(
                                    h.h1
                                        .class("text-display font-semibold tracking-[-0.02em]")
                                        .children("Hey, I’m Artisann."),
                                    h.p
                                        .class("text-base text-muted-foreground")
                                        .children("A developer & automation architect in Dallas."),
                                ),
                            h.section
                                .attrs({
                                    "aria-labelledby": "about-heading",
                                    "data-design-node": "i5zhN",
                                })
                                .class("flex flex-col gap-2")
                                .children(
                                    h.h2
                                        .id("about-heading")
                                        .class("text-heading font-semibold")
                                        .children("A little about me"),
                                    h.ul
                                        .class(
                                            "flex flex-col gap-2 text-label text-muted-foreground",
                                        )
                                        .children(
                                            content.facts.map(({ id, icon, label }) =>
                                                h.li
                                                    .key(id)
                                                    .class("flex items-center gap-2.5")
                                                    .children(
                                                        Icon(h, FACT_ICONS[icon], 17),
                                                        h.span.children(label),
                                                    ),
                                            ),
                                        ),
                                    h.div.class("flex flex-col gap-1.5 pt-2 pl-7").children(
                                        h.h3
                                            .class("text-aside text-muted-foreground")
                                            .children("Personal records"),
                                        h.dl.class("flex flex-col gap-1.5").children(
                                            (
                                                [
                                                    ["Bench", content.records.bench],
                                                    ["Squat", content.records.squat],
                                                    ["Deadlift", content.records.deadlift],
                                                ] as const
                                            ).map(([label, value]) =>
                                                h.div
                                                    .class("flex justify-between gap-3")
                                                    .children(
                                                        h.dt
                                                            .class(
                                                                "text-aside text-muted-foreground",
                                                            )
                                                            .children(label),
                                                        h.dd
                                                            .class(
                                                                "text-label font-semibold tabular-nums",
                                                            )
                                                            .children(String(value)),
                                                    ),
                                            ),
                                        ),
                                    ),
                                ),
                            h.section
                                .attrs({
                                    "aria-labelledby": "domains-heading",
                                    "data-portfolio-section": "domains",
                                })
                                .class("flex flex-col gap-2")
                                .children(
                                    h.h2
                                        .id("domains-heading")
                                        .class("text-heading font-semibold")
                                        .children("Domain list"),
                                    h.ul.class("grid grid-cols-2 gap-x-4").children(
                                        DOMAINS.map((domain) =>
                                            h.li.children(
                                                h.a
                                                    .attr("href", `https://${domain}`)
                                                    .class(
                                                        "flex min-h-11 items-center gap-1 text-label font-medium text-primary",
                                                    )
                                                    .children(
                                                        domain,
                                                        Icon(
                                                            h,
                                                            ArrowUpRight01Icon,
                                                            12,
                                                            "text-muted-foreground",
                                                        ),
                                                    ),
                                            ),
                                        ),
                                    ),
                                ),
                            Gallery(h, {
                                key: "life-desktop",
                                props: { placement: "life-desktop" },
                            }),
                        ),
                    Card(h, "gap-3 lg:col-span-2 lg:col-start-2 lg:row-start-1")
                        .attrs({
                            id: "work",
                            "data-portfolio-section": "deployed-apps",
                            "data-design-node": "LWPRy",
                        })
                        .children(
                            ProjectCarousel(h, {
                                key: "apps",
                                props: { kind: "apps", projects: content.apps },
                            }),
                        ),
                    h.div
                        .attrs({
                            "data-portfolio-section": "listening-notes",
                            "data-design-node": "Y5A1J",
                        })
                        .class("flex min-w-0 flex-col gap-6 lg:col-start-2 lg:row-start-3 lg:gap-4")
                        .children(
                            MusicWidget(h, {}),
                            h.div
                                .attrs({
                                    "data-portfolio-section": "socials",
                                    "data-design-node": "I7lMtH",
                                })
                                .children(
                                    content.socials.length === 0
                                        ? h.p
                                              .class("text-caption text-muted-foreground")
                                              .children("Nowhere else yet.")
                                        : h.ul
                                              .attr("aria-label", "Elsewhere")
                                              .class("flex flex-wrap items-center gap-3")
                                              .children(
                                                  content.socials.map(({ id, icon, label, url }) =>
                                                      h.li.key(id).children(
                                                          h.a
                                                              .attrs({
                                                                  href: url,
                                                                  "aria-label": label,
                                                                  title: label,
                                                              })
                                                              .class(
                                                                  "flex size-11 items-center justify-center text-primary lg:size-9",
                                                              )
                                                              .children(
                                                                  Icon(h, SOCIAL_ICONS[icon], 18),
                                                              ),
                                                      ),
                                                  ),
                                              ),
                                ),
                        ),
                    Card(
                        h,
                        "min-h-0 overflow-hidden lg:col-span-2 lg:col-start-2 lg:row-start-2 lg:h-full lg:min-h-64",
                    )
                        .attrs({
                            "data-portfolio-section": "open-source",
                            "data-design-node": "lTwEH",
                        })
                        .children(
                            ProjectCarousel(h, {
                                key: "openSource",
                                props: { kind: "openSource", projects: content.openSource },
                            }),
                        ),
                    Card(h, "[--card-spacing:--spacing(3)] lg:col-start-4 lg:row-start-1")
                        .attrs({
                            "data-portfolio-section": "cat-gallery",
                            "data-design-node": "S3g7P",
                        })
                        .children(Gallery(h, { key: "cats", props: { placement: "cats" } })),
                    h.div
                        .attrs({
                            "data-portfolio-section": "git-history",
                            "data-design-node": "nYszh",
                        })
                        .class(
                            "grid min-w-0 lg:col-span-3 lg:col-start-2 lg:row-start-5 lg:min-h-68",
                        )
                        .children(GithubWidget(h, { props: { year: h.props.year } })),
                    Gallery(h, { key: "life-mobile", props: { placement: "life-mobile" } }),
                    Card(h, "lg:col-span-3 lg:col-start-2 lg:row-start-4")
                        .attrs({ "data-portfolio-section": "uses", "data-design-node": "s6ZG2G" })
                        .children(
                            h.div
                                .class(
                                    `${CARD_CONTENT} grid grid-cols-2 gap-x-5 gap-y-4 lg:grid-cols-3 lg:gap-x-8`,
                                )
                                .children(
                                    [
                                        {
                                            heading: "Software",
                                            items: content.uses.software,
                                            className: "",
                                        },
                                        {
                                            heading: "Hardware",
                                            items: content.uses.hardware,
                                            className:
                                                "col-span-2 row-start-2 lg:col-span-1 lg:col-start-2 lg:row-start-1",
                                        },
                                        {
                                            heading: "Languages",
                                            items: content.uses.languages,
                                            className: "col-start-2 lg:col-start-3 lg:row-start-1",
                                        },
                                    ].map(({ heading, items, className }) =>
                                        h.section
                                            .class("flex min-w-0 flex-col gap-1.5", className)
                                            .children(
                                                h.h3
                                                    .class("text-subheading font-semibold")
                                                    .children(heading),
                                                h.ul
                                                    .class("flex flex-col gap-1 text-base")
                                                    .children(
                                                        items.length === 0
                                                            ? h.li
                                                                  .class("text-muted-foreground")
                                                                  .children("—")
                                                            : items.map((item) =>
                                                                  h.li.children(item.label),
                                                              ),
                                                    ),
                                            ),
                                    ),
                                ),
                        ),
                    h.div
                        .attrs({
                            "data-portfolio-section": "experience-socials",
                            "data-design-node": "usrua",
                        })
                        .class(
                            "grid min-w-0 gap-6 lg:col-span-2 lg:col-start-3 lg:row-start-3 lg:gap-4",
                        )
                        .children(
                            Card(h, "gap-3 [--card-spacing:--spacing(4)]")
                                .attrs({
                                    "data-size": "sm",
                                    "data-portfolio-section": "work-experience",
                                    "data-design-node": "tXZgT",
                                })
                                .children(
                                    h.div
                                        .class(CARD_HEADER)
                                        .children(
                                            h.h2
                                                .id("experience-heading")
                                                .class(
                                                    "text-title font-semibold tracking-[-0.02em]",
                                                )
                                                .children("Work experience"),
                                        ),
                                    h.div.class(CARD_CONTENT).children(
                                        h.ul.class("flex flex-col gap-3").children(
                                            content.experience.map(
                                                ({ id, company, years, title }) =>
                                                    h.li
                                                        .key(id)
                                                        .class("flex flex-col gap-0.5")
                                                        .children(
                                                            h.div
                                                                .class(
                                                                    "flex items-center justify-between gap-3",
                                                                )
                                                                .children(
                                                                    h.h3
                                                                        .class(
                                                                            "min-w-0 text-label leading-[1.375rem] font-semibold lg:leading-5",
                                                                        )
                                                                        .children(company),
                                                                    h.p
                                                                        .class(
                                                                            "shrink-0 text-caption text-right text-muted-foreground",
                                                                        )
                                                                        .children(years),
                                                                ),
                                                            h.p
                                                                .class(
                                                                    "text-caption text-muted-foreground",
                                                                )
                                                                .children(title),
                                                        ),
                                            ),
                                        ),
                                    ),
                                ),
                        ),
                    h.div
                        .attrs({
                            "data-portfolio-section": "status-weather",
                            "data-design-node": "oaer3",
                        })
                        .class(
                            "grid min-w-0 gap-6 lg:col-start-4 lg:row-start-2 lg:min-h-64 lg:grid-rows-[auto_auto_1fr] lg:gap-4",
                        )
                        .children(
                            StatusWidget(h, {}),
                            WeatherWidget(h, {}),
                            h.div
                                .class("h-full min-h-52.25 max-lg:hidden")
                                .children(
                                    Notes(h, { key: "desktop", props: { placement: "desktop" } }),
                                ),
                        ),
                    h.div
                        .class("min-w-0 lg:hidden")
                        .children(Notes(h, { key: "mobile", props: { placement: "mobile" } })),
                    h.div
                        .attr("data-portfolio-section", "bottom-contact")
                        .class(
                            "flex flex-col gap-5 pt-6 lg:col-start-1 lg:row-start-5 lg:gap-8 lg:self-end lg:pt-0 lg:pr-8",
                        )
                        .children(
                            AssetImage(h, {
                                asset: PIXEL_CATS,
                                alt: "Two pixel-art cats sitting together",
                                width: 124,
                                className: "h-26.5 w-31 object-contain",
                                loading: "lazy",
                            }),
                            h.section
                                .attrs({
                                    "aria-labelledby": "contact-heading",
                                    "data-design-node": "d6Lg3",
                                })
                                .class("flex flex-col gap-3")
                                .children(
                                    h.h2
                                        .id("contact-heading")
                                        .class("text-heading font-semibold")
                                        .children("Good things start with a hello."),
                                    h.a
                                        .attr("href", "mailto:hello@artisann.dev")
                                        .class(
                                            "flex h-11 items-center text-label font-medium text-primary lg:h-auto",
                                        )
                                        .children("hello@artisann.dev"),
                                    h.p
                                        .class("text-aside text-muted-foreground")
                                        .children(
                                            "Have a project, a question, or a cat photo? My inbox is open.",
                                        ),
                                ),
                        ),
                ),
            h.footer
                .attrs({ "data-portfolio-section": "footer", "data-design-node": "Ea0Rh" })
                .class(
                    "flex flex-col gap-2 pt-2.5 text-aside text-muted-foreground lg:flex-row lg:justify-between lg:gap-4",
                )
                .children(
                    h.p.children("A small corner of the internet, made mine."),
                    h.p.children("Artisann · Dallas, TX"),
                ),
        );

    return NotesProvider(h, {
        props: {
            notes: content.notes,
            siteKey: h.props.siteKey,
            composerEnabled: h.props.composerEnabled,
        },
        view: () => page,
    });
});

export const PortfolioPageNoDeps = PortfolioPageDef.make({
    init: ($) => $.set({ theme: "dark" }).run(ReadTheme.make({})),
    update: {
        ClickedThemeToggle: ($) =>
            $.run(ShowAndStoreTheme.make({ theme: $.model.theme === "dark" ? "light" : "dark" })),
        CompletedReadTheme: ($, { theme }) => $.evolve({ theme }),
        CompletedApplyTheme: ($, { theme }) => $.evolve({ theme }),
    },
    // index.html owns the title, so it stays before the canonical link in the composed page.
    head: () => [HtmlHead.lang("en")],
    view: portfolioPageView,
});

/**
 * The portfolio page. The browser resolves the page-relative `/api` reads against its own
 * origin; the server render fetches nothing.
 */
export const PortfolioPage = PortfolioPageNoDeps.pipe(
    Component.provide(
        Layer.mergeAll(GetSiteContent.layer, WatchPublishedContent.layer, SubmitNote.layer).pipe(
            Layer.provideMerge(PublishedContentFeed.layer),
        ),
    ),
);
