import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import type { DeployedApp, SiteContent } from "@artisann-port/portfolio-domain/content";
import type { GithubSnapshot } from "@artisann-port/presence/github-schema";
import { projectPreviewUrl } from "@artisann-port/presence/projects";
import type { Weather } from "@artisann-port/presence/api";

import { GetGithub } from "#queries/GetGithub";
import { GetSiteContent } from "#queries/GetSiteContent";
import { GetWeather } from "#queries/GetWeather";
import { PortfolioTag, hostOf } from "./content.ts";
import type { GithubReading, SiteReading } from "./content.ts";
import { jobs, projects, toolkit } from "./resume.ts";
import type { Project } from "./resume.ts";
import { sprite } from "./sprites.ts";
import "./zen.css";

const ZenPage = Schema.Literals(["github", "resume", "blog", "blocky", "cats"]);

type ZenPage = typeof ZenPage.Type;

const ZenModel = Schema.Struct({
    history: Schema.Array(ZenPage),
    at: Schema.Int,
    sidebar: Schema.Boolean,
    brokenPreviews: Schema.Array(Schema.String),
});

type ZenModel = typeof ZenModel.Type;

const ZenMessage = UiSchema.TaggedEnum({
    ClickedPage: { page: ZenPage },
    ClickedBack: {},
    ClickedForward: {},
    ClickedReload: {},
    ClickedSidebarToggle: {},
    FailedPreview: { id: Schema.String },
});

type ZenMessage = typeof ZenMessage.Type;

class ReloadPortfolio extends Command.Service<ReloadPortfolio>()("zen/ReloadPortfolio", {
    invalidates: () => [PortfolioTag],
}) {
    static readonly layer = this.toLayer(() => Effect.void);
}

type Sheet = "github" | "resume" | "blog";

interface Crop {
    readonly sheet: Sheet;
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

/** Source rectangles in the 1470×620 Pencil screenshots, padded by a pixel for anti-aliased edges. */
const crops = {
    lights: { sheet: "github", x: 17, y: 19, w: 60, h: 17 },
    sidebarToggle: { sheet: "github", x: 165, y: 17, w: 22, h: 20 },
    back: { sheet: "github", x: 212, y: 18, w: 20, h: 18 },
    forward: { sheet: "github", x: 255, y: 18, w: 20, h: 18 },
    reload: { sheet: "github", x: 298, y: 17, w: 20, h: 20 },
    lock: { sheet: "github", x: 386, y: 18, w: 16, h: 18 },
    star: { sheet: "github", x: 1297, y: 17, w: 19, h: 20 },
    download: { sheet: "github", x: 1384, y: 16, w: 19, h: 21 },
    menu: { sheet: "github", x: 1425, y: 17, w: 22, h: 19 },
    blocky: { sheet: "github", x: 36, y: 63, w: 40, h: 40 },
    cats: { sheet: "github", x: 132, y: 65, w: 35, h: 38 },
    githubTab: { sheet: "resume", x: 26, y: 183, w: 22, h: 24 },
    resumeTab: { sheet: "github", x: 28, y: 237, w: 18, h: 24 },
    blogTab: { sheet: "github", x: 26, y: 292, w: 22, h: 22 },
    folder: { sheet: "github", x: 21, y: 581, w: 24, h: 19 },
    book: { sheet: "github", x: 94, y: 579, w: 18, h: 22 },
    sliders: { sheet: "github", x: 163, y: 581, w: 21, h: 18 },
    avatar: { sheet: "github", x: 328, y: 80, w: 76, h: 76 },
    octocat: { sheet: "github", x: 1197, y: 107, w: 22, h: 23 },
    repo: { sheet: "github", x: 356, y: 237, w: 19, h: 22 },
    arrow: { sheet: "github", x: 1294, y: 254, w: 18, h: 19 },
    dot: { sheet: "resume", x: 352, y: 250, w: 27, h: 28 },
    blogCats: { sheet: "blog", x: 760, y: 211, w: 139, h: 147 },
} satisfies Record<string, Crop>;

const sheets = {
    "--zen-github": `url("${sprite("Zen-github.webp")}")`,
    "--zen-resume": `url("${sprite("Zen-resume.webp")}")`,
    "--zen-blog": `url("${sprite("Zen-blog.webp")}")`,
};

const tagline = "Developer & automation architect · Dallas, TX";

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const levels = [
    "NONE",
    "FIRST_QUARTILE",
    "SECOND_QUARTILE",
    "THIRD_QUARTILE",
    "FOURTH_QUARTILE",
] as const;

const placeholderWeeks = [27, 26] as const;

const dayLabel = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
});

const count = new Intl.NumberFormat("en-US");

const tabs = [
    { page: "github", label: "GitHub", icon: crops.githubTab },
    { page: "resume", label: "Resume", icon: crops.resumeTab },
    { page: "blog", label: "Blog", icon: crops.blogTab },
] as const;

const apps = [
    { page: "blocky", host: "blocky.so", label: "Blocky", icon: crops.blocky },
    { page: "cats", host: "jakes.cat", label: "Jake's Cats", icon: crops.cats },
] as const;

type Weeks = GithubSnapshot["calendar"]["weeks"];

function current(model: ZenModel): ZenPage {
    return model.history[model.at] ?? "github";
}

function CropImage<M>(h: Html.H<M>, crop: Crop) {
    return h.span
        .class("zen-crop")
        .attr("aria-hidden", "true")
        .style({
            "--sheet": `var(--zen-${crop.sheet})`,
            "--x": String(crop.x),
            "--y": String(crop.y),
            "--w": String(crop.w),
            "--h": String(crop.h),
        });
}

function socialUrl(content: SiteContent, icon: "github" | "mail") {
    return Arr.findFirst(content.socials, (social) => social.icon === icon).pipe(
        Option.map((social) => social.url),
    );
}

function appFor(content: SiteContent, host: string): Option.Option<DeployedApp> {
    return Arr.findFirst(content.apps, (app) => hostOf(app.url) === host);
}

function address(page: ZenPage, githubUrl: Option.Option<string>): string {
    switch (page) {
        case "github":
            return Option.match(githubUrl, {
                onNone: () => "github.com/ImArtisann",
                onSome: (url) => Str.replace(url, /^https:\/\/(www\.)?/u, ""),
            });
        case "resume":
            return `${location.host}/resume`;
        case "blog":
            return `${location.host}/blog`;
        case "blocky":
            return "blocky.so";
        case "cats":
            return "jakes.cat";
    }
}

function FreshnessNotice<M>(h: Html.H<M>, reading: SiteReading) {
    switch (reading.freshness) {
        case "live":
            return null;
        case "saved":
            return h.p
                .class("zen-note")
                .attr("role", "status")
                .children("Showing the last saved copy. Reload to try again.");
        case "offline":
            return h.p
                .class("zen-note")
                .attr("role", "status")
                .children("Offline. Showing the published defaults. Reload to try again.");
    }
}

function Profile<M>(h: Html.H<M>, content: SiteContent, profileUrl: string) {
    const links = Arr.filter(content.socials, (social) => social.icon !== "github");

    return h.header.class("zen-profile").children(
        CropImage(h, crops.avatar).class("zen-avatar"),
        h.div.class("zen-profile-text").children(
            h.h2.class("zen-name").children(repoName(profileUrl, "ImArtisann")),
            h.p.class("zen-tagline").children(tagline),
            h.ul
                .class("zen-socials")
                .attr("aria-label", "Contact")
                .children(
                    h.li
                        .key("website")
                        .children(h.a.attr("href", location.origin).children(location.host)),
                    Arr.map(links, (social) =>
                        h.li.key(social.id).children(
                            social.icon === "mail"
                                ? h.a
                                      .attr("href", social.url)
                                      .children(Str.replace(social.url, /^mailto:/u, ""))
                                : h.a
                                      .attrs({
                                          href: social.url,
                                          target: "_blank",
                                          rel: "noopener",
                                      })
                                      .children(social.label),
                        ),
                    ),
                ),
        ),
        h.a
            .class("zen-button")
            .attrs({ href: profileUrl, target: "_blank", rel: "noopener" })
            .children(CropImage(h, crops.octocat), "View profile"),
    );
}

function monthLabels(weeks: Weeks, year: number) {
    return Arr.flatMap(months, (label, month) => {
        const first = `${year}-${Str.padStart(String(month + 1), 2, "0")}-01`;

        const column = Arr.findFirstIndex(weeks, (week) =>
            Arr.some(week.contributionDays, (day) => day.date === first),
        );

        return Option.isSome(column) ? [{ label, column: column.value }] : [];
    });
}

function splitAtJuly(weeks: Weeks, year: number): readonly [Weeks, Weeks] {
    const july = Arr.findFirstIndex(weeks, (week) => week.firstDay >= `${year}-07-01`);

    return Option.isSome(july) ? Arr.splitAt(weeks, july.value) : [weeks, []];
}

function HeatHalf<M>(h: Html.H<M>, weeks: Weeks, year: number, today: string) {
    return h.div
        .class("zen-heat-half")
        .style({ "--weeks": String(Math.max(weeks.length, 1)) })
        .children(
            h.div
                .class("zen-heat-months")
                .children(
                    Arr.map(monthLabels(weeks, year), ({ label, column }) =>
                        h.span.style({ gridColumnStart: String(column + 1) }).children(label),
                    ),
                ),
            h.div.class("zen-heat-grid").children(
                Arr.flatMap(weeks, (week) =>
                    Arr.makeBy(7, (weekday) =>
                        Option.match(
                            Arr.findFirst(week.contributionDays, (day) => day.weekday === weekday),
                            {
                                onNone: () => h.span.class("zen-cell", "is-empty"),
                                onSome: (day) => {
                                    const label = DateTime.formatIntl(
                                        DateTime.makeUnsafe(`${day.date}T12:00:00Z`),
                                        dayLabel,
                                    );

                                    return day.date > today
                                        ? h.span
                                              .class("zen-cell", "is-upcoming")
                                              .attr("title", `${label}: upcoming`)
                                        : h.span
                                              .class("zen-cell")
                                              .attr("data-level", day.contributionLevel)
                                              .attr(
                                                  "title",
                                                  `${label}: ${day.contributionCount} contributions`,
                                              );
                                },
                            },
                        ),
                    ),
                ),
            ),
        );
}

function PlaceholderHalf<M>(h: Html.H<M>, weeks: number) {
    return h.div
        .class("zen-heat-half")
        .style({ "--weeks": String(weeks) })
        .children(
            h.div.class("zen-heat-months"),
            h.div
                .class("zen-heat-grid")
                .children(
                    Arr.makeBy(weeks * 7, () =>
                        h.span.class("zen-cell").attr("data-level", "NONE"),
                    ),
                ),
        );
}

function Legend<M>(h: Html.H<M>) {
    return h.p
        .class("zen-legend")
        .attr("aria-hidden", "true")
        .children(
            "Less",
            Arr.map(levels, (level) => h.span.class("zen-cell").attr("data-level", level)),
            "More",
        );
}

function Contributions<M>(
    h: Html.H<M>,
    result: AsyncResult.AsyncResult<GithubReading, unknown>,
    reload: M,
) {
    return Option.match(AsyncResult.value(result), {
        onNone: () => {
            const failed = AsyncResult.isFailure(result);

            return h.section
                .class("zen-section")
                .attr("aria-labelledby", "zen-contributions")
                .children(
                    h.h3
                        .id("zen-contributions")
                        .class("zen-heading")
                        .children(failed ? "Contributions" : "Loading contributions…"),
                    h.div
                        .class("zen-heat", failed && "is-dim")
                        .attr("aria-busy", failed ? "false" : "true")
                        .children(
                            h.div
                                .class("zen-heat-halves")
                                .attr("aria-hidden", "true")
                                .children(
                                    PlaceholderHalf(h, placeholderWeeks[0]),
                                    PlaceholderHalf(h, placeholderWeeks[1]),
                                ),
                            failed
                                ? h.p
                                      .class("zen-heat-status")
                                      .attr("role", "status")
                                      .children(
                                          "GitHub activity is temporarily unavailable. ",
                                          h.button
                                              .attr("type", "button")
                                              .class("zen-text-button")
                                              .on("click", reload)
                                              .children("Try again"),
                                      )
                                : Legend(h),
                        ),
                );
        },
        onSome: ({ snapshot, saved }) => {
            const total = count.format(snapshot.calendar.totalContributions);
            const [first, second] = splitAtJuly(snapshot.calendar.weeks, snapshot.year);
            const today = Str.slice(snapshot.updatedAt, 0, 10);

            return h.section
                .class("zen-section")
                .attr("aria-labelledby", "zen-contributions")
                .children(
                    h.h3
                        .id("zen-contributions")
                        .class("zen-heading")
                        .children(
                            `${total} contributions in ${snapshot.year}`,
                            (saved || snapshot.stale) &&
                                h.span.class("zen-muted").children(" · last saved activity"),
                        ),
                    h.div.class("zen-heat").children(
                        h.p
                            .class("zen-sr")
                            .children(
                                `${total} GitHub contributions in ${snapshot.year}. Each square is one day, shaded from less to more contributions.`,
                            ),
                        h.div
                            .class("zen-heat-halves")
                            .attr("aria-hidden", "true")
                            .children(
                                HeatHalf(h, first, snapshot.year, today),
                                second.length > 0 && HeatHalf(h, second, snapshot.year, today),
                            ),
                        Legend(h),
                    ),
                );
        },
    });
}

function repoName(url: string, fallback: string): string {
    return Option.getOrElse(
        Arr.last(Arr.filter(Str.split(new URL(url).pathname, "/"), Str.isNonEmpty)),
        () => fallback,
    );
}

interface ProjectCard {
    readonly id: string;
    readonly name: string;
    readonly meta: string;
    readonly badge: Option.Option<string>;
    readonly url: Option.Option<string>;
    readonly stack: ReadonlyArray<string>;
    readonly description: Option.Option<string>;
    readonly highlights: ReadonlyArray<string>;
}

function projectCard(project: Project, app: Option.Option<DeployedApp>): ProjectCard {
    return {
        id: project.id,
        name: project.name,
        meta: `${project.summary} · ${project.years}`,
        badge:
            project.inDevelopment === true ? Option.some("In development") : Option.as(app, "Live"),
        url: Option.map(app, (found) => found.url),
        stack: project.stack,
        description: Option.none(),
        highlights: project.highlights,
    };
}

/** Résumé projects merged with the live apps from site content; a live app that is also a résumé project appears once, with its live link. */
function projectCards(content: SiteContent): ReadonlyArray<ProjectCard> {
    const resume = Arr.map(projects, (project) =>
        projectCard(
            project,
            Option.flatMap(Option.fromNullishOr(project.host), (host) => appFor(content, host)),
        ),
    );

    const resumeHosts = Arr.flatMap(projects, (project) =>
        project.host === undefined ? [] : [project.host],
    );

    const launches = Arr.map(
        Arr.filter(content.apps, (app) => !resumeHosts.includes(hostOf(app.url))),
        (app): ProjectCard => ({
            id: app.id,
            name: app.name,
            meta: hostOf(app.url),
            badge: Option.some("Live"),
            url: Option.some(app.url),
            stack: [],
            description: Option.some(app.description),
            highlights: [],
        }),
    );

    return [
        ...Arr.filter(resume, (card) => Option.isSome(card.url)),
        ...launches,
        ...Arr.filter(resume, (card) => Option.isNone(card.url)),
    ];
}

function ProjectItem<M>(h: Html.H<M>, card: ProjectCard) {
    return h.li
        .key(card.id)
        .class("zen-project")
        .children(
            h.div.class("zen-project-head").children(
                h.h4.class("zen-project-name").children(
                    Option.match(card.url, {
                        onNone: () => card.name,
                        onSome: (url) =>
                            h.a
                                .attrs({ href: url, target: "_blank", rel: "noopener" })
                                .children(card.name, CropImage(h, crops.arrow)),
                    }),
                ),
                Option.match(card.badge, {
                    onNone: () => null,
                    onSome: (badge) =>
                        h.span
                            .class("zen-badge", Option.isSome(card.url) && "is-live")
                            .children(badge),
                }),
            ),
            h.p.class("zen-project-meta").children(card.meta),
            card.stack.length > 0 &&
                h.p.class("zen-project-stack").children(Arr.join(card.stack, " · ")),
            Option.match(card.description, {
                onNone: () => null,
                onSome: (description) => h.p.class("zen-project-text").children(description),
            }),
            card.highlights.length > 0 &&
                h.ul
                    .class("zen-points")
                    .children(Arr.map(card.highlights, (point) => h.li.key(point).children(point))),
        );
}

function GithubPage<M>(
    h: Html.H<M>,
    content: SiteContent,
    github: AsyncResult.AsyncResult<GithubReading, unknown>,
    reload: M,
) {
    const profileUrl = Option.getOrElse(
        socialUrl(content, "github"),
        () => "https://github.com/ImArtisann",
    );

    return [
        Profile(h, content, profileUrl),
        h.section
            .class("zen-section")
            .attr("aria-labelledby", "zen-projects")
            .children(
                h.h3.id("zen-projects").class("zen-heading").children("Projects"),
                h.ul
                    .class("zen-projects")
                    .children(Arr.map(projectCards(content), (card) => ProjectItem(h, card))),
            ),
        h.section
            .class("zen-section")
            .attr("aria-labelledby", "zen-repositories")
            .children(
                h.h3.id("zen-repositories").class("zen-heading").children("Repositories"),
                content.openSource.length === 0
                    ? h.p.class("zen-muted").children("No highlighted repositories yet.")
                    : h.ul.class("zen-repos").children(
                          Arr.map(content.openSource, (project) =>
                              h.li.key(project.id).children(
                                  h.a
                                      .class("zen-repo")
                                      .attrs({
                                          href: project.url,
                                          target: "_blank",
                                          rel: "noopener",
                                      })
                                      .children(
                                          h.span
                                              .class("zen-repo-title")
                                              .children(
                                                  CropImage(h, crops.repo),
                                                  h.span
                                                      .class("zen-repo-name")
                                                      .children(
                                                          repoName(project.url, project.name),
                                                      ),
                                                  h.span.class("zen-badge").children("Public"),
                                              ),
                                          h.span
                                              .class("zen-repo-description")
                                              .children(project.description),
                                          CropImage(h, crops.arrow).class("zen-repo-arrow"),
                                      ),
                              ),
                          ),
                      ),
            ),
        Contributions(h, github, reload),
    ];
}

function ResumePage<M>(h: Html.H<M>) {
    return [
        h.section
            .class("zen-section")
            .attr("aria-labelledby", "zen-experience")
            .children(
                h.h2.id("zen-experience").class("zen-heading").children("Work experience"),
                h.ol.class("zen-card", "zen-jobs").children(
                    Arr.map(jobs, (job) =>
                        h.li
                            .key(job.id)
                            .class("zen-job")
                            .children(
                                h.div
                                    .class("zen-job-head")
                                    .children(
                                        CropImage(h, crops.dot),
                                        h.h3.class("zen-job-company").children(job.company),
                                        h.p
                                            .class("zen-job-years")
                                            .children(`${job.start} – ${job.end}`),
                                    ),
                                h.p
                                    .class("zen-job-title")
                                    .children(
                                        job.location === undefined
                                            ? job.title
                                            : `${job.title} · ${job.location}`,
                                    ),
                                h.ul
                                    .class("zen-points")
                                    .children(
                                        Arr.map(job.achievements, (point) =>
                                            h.li.key(point).children(point),
                                        ),
                                    ),
                            ),
                    ),
                ),
            ),
        h.section
            .class("zen-section")
            .attr("aria-labelledby", "zen-toolkit")
            .children(
                h.h2.id("zen-toolkit").class("zen-heading").children("Tools & languages"),
                h.div
                    .class("zen-groups")
                    .children(
                        Arr.map(toolkit, (group) => ChipGroup(h, group.heading, group.items)),
                    ),
            ),
    ];
}

function ChipGroup<M>(h: Html.H<M>, heading: string, items: ReadonlyArray<string>) {
    return h.div
        .key(heading)
        .class("zen-group")
        .children(
            h.h3.class("zen-group-heading").children(heading),
            h.ul
                .class("zen-chips")
                .children(Arr.map(items, (item) => h.li.key(item).children(item))),
        );
}

function BlogPage<M>(h: Html.H<M>) {
    return h.section
        .class("zen-blog")
        .attr("aria-labelledby", "zen-blog-title")
        .children(
            h.h2.id("zen-blog-title").class("zen-name").children("Blog"),
            CropImage(h, crops.blogCats).class("zen-blog-cats"),
            h.p.class("zen-muted").children("No posts yet."),
        );
}

function AppPage(
    h: Html.H<ZenMessage>,
    content: SiteContent,
    entry: (typeof apps)[number],
    brokenPreviews: ReadonlyArray<string>,
) {
    const app = appFor(content, entry.host);
    const name = Option.match(app, { onNone: () => entry.label, onSome: (found) => found.name });

    const url = Option.match(app, {
        onNone: () => `https://${entry.host}`,
        onSome: (found) => found.url,
    });

    return h.article
        .class("zen-app")
        .attr("aria-labelledby", "zen-app-title")
        .children(
            h.header
                .class("zen-app-header")
                .children(
                    h.span.class("zen-app-tile").children(CropImage(h, entry.icon)),
                    h.div
                        .class("zen-profile-text")
                        .children(
                            h.h2.id("zen-app-title").class("zen-name").children(name),
                            h.p.class("zen-tagline").children(entry.host),
                        ),
                ),
            Option.match(app, {
                onNone: () =>
                    h.p
                        .class("zen-app-description", "zen-muted")
                        .children("The live description couldn't load right now."),
                onSome: (found) => h.p.class("zen-app-description").children(found.description),
            }),
            Option.match(
                Option.filter(app, (found) => !brokenPreviews.includes(found.id)),
                {
                    onNone: () => null,
                    onSome: (found) =>
                        h.figure.class("zen-app-preview").children(
                            h.img
                                .attrs({
                                    src: projectPreviewUrl(found, location.origin),
                                    alt: `${found.name} website preview`,
                                    loading: "lazy",
                                    decoding: "async",
                                    width: "1200",
                                    height: "630",
                                })
                                .on("error", ZenMessage.FailedPreview({ id: found.id })),
                        ),
                },
            ),
            h.a
                .class("zen-button", "zen-visit")
                .attrs({ href: url, target: "_blank", rel: "noopener" })
                .children(`Visit ${entry.host}`, CropImage(h, crops.arrow)),
        );
}

function Page(
    h: Html.H<ZenMessage>,
    model: ZenModel,
    reading: SiteReading,
    github: AsyncResult.AsyncResult<GithubReading, unknown>,
) {
    const reload = ZenMessage.ClickedReload();
    const page = current(model);

    switch (page) {
        case "github":
            return GithubPage(h, reading.content, github, reload);
        case "resume":
            return ResumePage(h);
        case "blog":
            return [BlogPage(h)];
        case "blocky":
            return [AppPage(h, reading.content, apps[0], model.brokenPreviews)];
        case "cats":
            return [AppPage(h, reading.content, apps[1], model.brokenPreviews)];
    }
}

function go(model: ZenModel, page: ZenPage) {
    return current(model) === page
        ? model
        : { ...model, history: [...model.history.slice(0, model.at + 1), page], at: model.at + 1 };
}

function ChromeButton(
    h: Html.H<ZenMessage>,
    label: string,
    icon: Crop,
    message: ZenMessage,
    enabled: boolean,
) {
    return h.button
        .class("zen-chrome-button")
        .attrs({ type: "button", "aria-label": label, title: label })
        .disabled(!enabled)
        .on("click", message)
        .children(CropImage(h, icon));
}

function Chrome(
    h: Html.H<ZenMessage>,
    model: ZenModel,
    reading: Option.Option<SiteReading>,
    loading: boolean,
) {
    const githubUrl = Option.flatMap(reading, ({ content }) => socialUrl(content, "github"));

    return h.div.class("zen-chrome").children(
        CropImage(h, crops.lights).class("zen-lights"),
        h.button
            .class("zen-chrome-button", "zen-sidebar-toggle")
            .attrs({
                type: "button",
                "aria-label": model.sidebar ? "Hide sidebar" : "Show sidebar",
                "aria-expanded": model.sidebar ? "true" : "false",
                title: "Toggle sidebar",
            })
            .on("click", ZenMessage.ClickedSidebarToggle())
            .children(CropImage(h, crops.sidebarToggle)),
        h.div
            .class("zen-history")
            .children(
                ChromeButton(h, "Back", crops.back, ZenMessage.ClickedBack(), model.at > 0),
                ChromeButton(
                    h,
                    "Forward",
                    crops.forward,
                    ZenMessage.ClickedForward(),
                    model.at < model.history.length - 1,
                ),
            ),
        h.button
            .class("zen-chrome-button", loading && "is-loading")
            .attrs({ type: "button", "aria-label": "Reload", title: "Reload" })
            .on("click", ZenMessage.ClickedReload())
            .children(CropImage(h, crops.reload)),
        h.div.class("zen-address").children(
            CropImage(h, crops.lock),
            h.span
                .class("zen-address-text")
                .attr("aria-label", "Address")
                .children(address(current(model), githubUrl)),
            CropImage(h, crops.star).class("zen-star"),
        ),
        CropImage(h, crops.download).class("zen-download"),
        CropImage(h, crops.menu).class("zen-menu"),
    );
}

function WeatherWidget(h: Html.H<ZenMessage>, result: AsyncResult.AsyncResult<Weather, unknown>) {
    const temperature = Option.match(AsyncResult.value(result), {
        onNone: () => (AsyncResult.isWaiting(result) ? "…" : "Unavailable"),
        onSome: ({ temperature, unit }) =>
            unit === "°C"
                ? `${Math.round(temperature * 1.8 + 32)}°F · ${Math.round(temperature)}°C`
                : `${Math.round(temperature)}${unit}`,
    });

    return h.div
        .class("zen-weather")
        .attrs({ role: "group", "aria-label": "Dallas weather" })
        .children(
            h.span
                .class("zen-thermometer")
                .style({ backgroundImage: `url(${sprite("Zen-thermometer.webp")})` }),
            h.span.class("zen-city").children("Dallas, TX"),
            h.span.class("zen-temperature").children(temperature),
        );
}

function Sidebar(
    h: Html.H<ZenMessage>,
    page: ZenPage,
    weather: AsyncResult.AsyncResult<Weather, unknown>,
) {
    return h.nav
        .class("zen-sidebar")
        .attr("aria-label", "Zen")
        .children(
            h.div.class("zen-pins").children(
                Arr.map(apps, (entry) =>
                    h.button
                        .key(entry.page)
                        .class("zen-pin")
                        .attrs({
                            type: "button",
                            "aria-label": entry.label,
                            title: entry.host,
                            "aria-current": page === entry.page ? "page" : undefined,
                        })
                        .on("click", ZenMessage.ClickedPage({ page: entry.page }))
                        .children(CropImage(h, entry.icon)),
                ),
            ),
            h.p.class("zen-space").children("Personal"),
            h.ul.class("zen-tabs").children(
                Arr.map(tabs, (tab) =>
                    h.li.key(tab.page).children(
                        h.button
                            .class("zen-tab")
                            .attrs({
                                type: "button",
                                "aria-current": page === tab.page ? "page" : undefined,
                            })
                            .on("click", ZenMessage.ClickedPage({ page: tab.page }))
                            .children(CropImage(h, tab.icon), h.span.children(tab.label)),
                    ),
                ),
            ),
            WeatherWidget(h, weather),
            h.div
                .class("zen-sidebar-foot")
                .attr("aria-hidden", "true")
                .children(
                    CropImage(h, crops.folder),
                    CropImage(h, crops.book),
                    CropImage(h, crops.sliders),
                ),
        );
}

const ZenNoDeps = Html.component({
    name: "Zen",
    model: ZenModel,
    message: ZenMessage,
    queries: {
        site: { query: GetSiteContent, args: () => ({}) },
        github: {
            query: GetGithub,
            args: ({ model }) => (current(model) === "github" ? {} : undefined),
        },
        weather: { query: GetWeather, args: () => ({}) },
    },
}).make({
    init: () => ({ history: ["github"], at: 0, sidebar: true, brokenPreviews: [] }),
    update: {
        ClickedPage: ($, { page }) => go($.model, page),
        ClickedBack: ($) => $.evolve({ at: (at) => Math.max(0, at - 1) }),
        ClickedForward: ($) =>
            $.evolve({ at: (at) => Math.min($.model.history.length - 1, at + 1) }),
        ClickedReload: ($) => $.evolve({ brokenPreviews: [] }).run(ReloadPortfolio.make()),
        ClickedSidebarToggle: ($) => $.evolve({ sidebar: (open) => !open }),
        FailedPreview: ($, { id }) =>
            $.evolve({ brokenPreviews: (ids) => (ids.includes(id) ? ids : [...ids, id]) }),
    },
    view: (h, model) => {
        const reading = AsyncResult.value(h.queries.site);

        const loading =
            AsyncResult.isWaiting(h.queries.site) ||
            (current(model) === "github" && AsyncResult.isWaiting(h.queries.github));

        return h.section
            .class("zen", !model.sidebar && "is-bare")
            .attr("aria-label", "Zen browser")
            .style(sheets)
            .children(
                Chrome(h, model, reading, loading),
                Sidebar(h, current(model), h.queries.weather),
                h.div
                    .key(current(model))
                    .class("zen-panel")
                    .attrs({ role: "document", tabindex: "-1" })
                    .children(
                        h.div.class("zen-page").children(
                            Option.match(reading, {
                                onNone: () =>
                                    h.p
                                        .class("zen-muted", "zen-loading")
                                        .attr("role", "status")
                                        .children("Loading…"),
                                onSome: (site) => [
                                    FreshnessNotice(h, site),
                                    ...Page(h, model, site, h.queries.github),
                                ],
                            }),
                        ),
                    ),
            );
    },
});

/** The Zen browser on the main monitor: GitHub, Resume and Blog tabs plus Blocky and jakes.cat detail pages. */
export const Zen = ZenNoDeps.pipe(Component.provide(ReloadPortfolio.layer));
