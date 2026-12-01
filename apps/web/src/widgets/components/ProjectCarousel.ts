import { DeployedApp, OpenSourceProject } from "@artisann-port/portfolio-domain/content";
import { CARD_CONTENT, ICON_BUTTON } from "#components/Classes";
import { Icon } from "#components/Icon";
import { ProjectKind } from "#domain/Content";
import { Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import {
    Album01Icon,
    ArrowUpRight01Icon,
    ChevronLeftIcon,
    ChevronRightIcon,
    ImageNotFound01Icon,
} from "@hugeicons-pro/core-solid-rounded";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { projectImageSource } from "../../lib/project-image.ts";

const Direction = Schema.Literals([-1, 1]);

type Direction = typeof Direction.Type;

export const ProjectCarouselProps = Schema.Struct({
    kind: ProjectKind,
    projects: Schema.Array(Schema.Union([DeployedApp, OpenSourceProject])),
});

export type ProjectCarouselProps = typeof ProjectCarouselProps.Type;

export const ProjectCarouselModel = Schema.Struct({
    selectedId: Schema.NullOr(Schema.String),
    direction: Direction,
    loadedImages: Schema.Array(Schema.String),
    failedImages: Schema.Array(Schema.String),
});

export type ProjectCarouselModel = typeof ProjectCarouselModel.Type;

export const ProjectCarouselMessage = UiSchema.TaggedEnum({
    ClickedPreviousProject: {},
    ClickedNextProject: {},
    CompletedAdoptImage: { src: Schema.String, failed: Schema.Boolean },
});

export type ProjectCarouselMessage = typeof ProjectCarouselMessage.Type;

/**
 * Settles a project preview's loaded or failed state, including an image that finished before
 * the page hydrated.
 */
export const AdoptImage = Mount.make(
    "AdoptImage",
    { args: { src: Schema.String } },
    (image: HTMLImageElement, { src }) =>
        Effect.callback<ProjectCarouselMessage>((resume) => {
            const complete = () =>
                resume(
                    Effect.succeed(
                        ProjectCarouselMessage.CompletedAdoptImage({
                            src,
                            failed: image.naturalWidth === 0,
                        }),
                    ),
                );

            if (image.complete) {
                complete();

                return;
            }

            image.addEventListener("load", complete, { once: true });
            image.addEventListener("error", complete, { once: true });

            return Effect.sync(() => {
                image.removeEventListener("load", complete);
                image.removeEventListener("error", complete);
            });
        }),
);

const selectedIndex = (props: ProjectCarouselProps, model: ProjectCarouselModel) =>
    Math.max(
        0,
        props.projects.findIndex((project) => project.id === model.selectedId),
    );

const step = (
    props: ProjectCarouselProps,
    model: ProjectCarouselModel,
    delta: Direction,
): ProjectCarouselModel => {
    const { projects } = props;

    const next =
        projects[(selectedIndex(props, model) + delta + projects.length) % projects.length];

    if (next === undefined) return model;
    // Revisiting a project retries its failed preview image.
    const src = projectImageSource(next);

    return {
        ...model,
        selectedId: next.id,
        direction: delta,
        failedImages: model.failedImages.filter((failed) => !Option.contains(src, failed)),
    };
};

const settle = (
    model: ProjectCarouselModel,
    src: string,
    failed: boolean,
): ProjectCarouselModel => ({
    ...model,
    loadedImages:
        failed || model.loadedImages.includes(src)
            ? model.loadedImages
            : [...model.loadedImages, src],
    failedImages:
        !failed || model.failedImages.includes(src)
            ? model.failedImages
            : [...model.failedImages, src],
});

/** One kind of project, a slide at a time, with its Open Graph preview. */
export const ProjectCarousel = Html.component({
    name: "ProjectCarousel",
    props: ProjectCarouselProps,
    model: ProjectCarouselModel,
    message: ProjectCarouselMessage,
}).make({
    init: () => ({ selectedId: null, direction: 1, loadedImages: [], failedImages: [] }),
    update: {
        ClickedPreviousProject: ($) => step($.props, $.model, -1),
        ClickedNextProject: ($) => step($.props, $.model, 1),
        CompletedAdoptImage: ($, { src, failed }) => settle($.model, src, failed),
    },
    view: (h, model) => {
        const { kind, projects } = h.props;
        const index = selectedIndex(h.props, model);
        const project = projects[index];

        if (project === undefined)
            return h.div
                .class(CARD_CONTENT)
                .children(
                    h.p
                        .class("text-caption text-muted-foreground")
                        .children(kind === "apps" ? "Nothing deployed yet." : "Nothing here yet."),
                );
        const url = new URL(project.url);

        const image = Option.filter(
            projectImageSource(project),
            (src) => !model.failedImages.includes(src),
        );

        const failed = Option.isNone(image);
        const loading = Option.exists(image, (src) => !model.loadedImages.includes(src));

        const placeholder = h.div
            .class(
                "absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl text-muted-foreground",
            )
            .attr("role", "status")
            .children(
                Icon(h, failed ? ImageNotFound01Icon : Album01Icon, 28),
                h.p
                    .class("text-image-caption text-muted-foreground")
                    .children(
                        failed
                            ? `Preview unavailable · Visit ${project.name}`
                            : kind === "apps"
                              ? "Website OG image"
                              : "GitHub OG image",
                    ),
            );

        const path = url.pathname.replace(/^\/+|\/+$/gu, "");

        const label =
            url.hostname === "github.com" && path.length > 0
                ? path
                : url.hostname.replace(/^www\./u, "");

        const slideFrom = `${model.direction * 20}px`;

        return h.div.class(`${CARD_CONTENT} flex min-h-0 flex-col gap-3 lg:flex-1`).children(
            h.div.class("relative min-w-0 overflow-hidden").children(
                h.a
                    .key(`${kind}-${project.id}-preview`)
                    .attrs({ href: project.url, "aria-label": `Visit ${project.name}` })
                    .class(
                        "portfolio-slide relative block aspect-[1200/630] w-full overflow-hidden rounded-xl bg-muted",
                    )
                    .style({ "--slide-from": slideFrom })
                    .children(
                        Option.match(image, {
                            onNone: () => placeholder,
                            onSome: (src) =>
                                h.img
                                    // A new source is a new element, so AdoptImage settles it too.
                                    .key(src)
                                    .attrs({
                                        src,
                                        alt: `${project.name} Open Graph preview`,
                                        width: "1200",
                                        height: "630",
                                        loading: "lazy",
                                        decoding: "async",
                                    })
                                    .class(
                                        "size-full object-cover transition-opacity duration-200 ease-out",
                                        loading && "opacity-0",
                                    )
                                    .onMount(AdoptImage({ src })),
                        }),
                        !failed && loading && placeholder,
                    ),
            ),
            h.div
                .class("flex h-11 items-center justify-between gap-3 lg:h-9")
                .attrs({
                    role: "group",
                    "aria-label":
                        kind === "apps" ? "Deployed apps carousel" : "Open source carousel",
                })
                .children(
                    h.span
                        .class("flex items-center gap-1.5")
                        .attr("aria-hidden", "true")
                        .children(
                            projects.map((_, position) =>
                                h.span.class(
                                    `h-1.25 rounded-full transition-[width] duration-200 ease-out ${position === index ? "w-4.5 bg-foreground" : "w-1.25 bg-muted-foreground/40"}`,
                                ),
                            ),
                        ),
                    h.span.class("flex items-center gap-3").children(
                        h.button
                            .attr("type", "button")
                            .class(ICON_BUTTON)
                            .disabled(projects.length < 2)
                            .attr("aria-label", "Previous project")
                            .on("click", ProjectCarouselMessage.ClickedPreviousProject())
                            .children(Icon(h, ChevronLeftIcon)),
                        h.button
                            .attr("type", "button")
                            .class(ICON_BUTTON)
                            .disabled(projects.length < 2)
                            .attr("aria-label", "Next project")
                            .on("click", ProjectCarouselMessage.ClickedNextProject())
                            .children(Icon(h, ChevronRightIcon)),
                    ),
                ),
            h.div
                .class("relative min-w-0 overflow-hidden")
                .attr("aria-live", "polite")
                .children(
                    h.div
                        .key(`${kind}-${project.id}-description`)
                        .class("portfolio-slide flex min-w-0 flex-col gap-2")
                        .style({ "--slide-from": slideFrom })
                        .children(
                            h.div
                                .class("flex flex-col gap-1")
                                .children(
                                    h.h3.class("text-project font-semibold").children(project.name),
                                    h.p
                                        .class("text-label text-muted-foreground")
                                        .children(project.description),
                                ),
                            h.a
                                .attr("href", project.url)
                                .class(
                                    "flex h-11 items-center text-caption font-medium text-primary lg:h-auto",
                                )
                                .children(label, Icon(h, ArrowUpRight01Icon, 12, "ml-1")),
                        ),
                ),
        );
    },
});
