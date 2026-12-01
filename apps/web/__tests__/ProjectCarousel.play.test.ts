import { HtmlLocator, HtmlPlay } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import { describe, it } from "vite-plus/test";
import { projectImageSource } from "../src/lib/project-image.ts";
import {
    AdoptImage,
    ProjectCarousel,
    ProjectCarouselMessage,
} from "../src/widgets/components/ProjectCarousel.ts";
import { content, play } from "./portfolio-fixtures.ts";

const SETTLED = "size-full object-cover transition-opacity duration-200 ease-out";

const image = (name: string) => Locator.attr("alt", `${name} Open Graph preview`);

const button = (name: string) => HtmlLocator.role("button", { name });

describe("ProjectCarousel", () => {
    it("settles a preview image and retries a failed one when the carousel returns to it", async () => {
        const [first, second] = content.openSource;
        const firstSrc = first === undefined ? null : projectImageSource(first);
        const secondSrc = second === undefined ? null : projectImageSource(second);

        if (first === undefined || second === undefined || firstSrc === null || secondSrc === null)
            throw new Error("fixture needs two GitHub projects");

        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(ProjectCarousel, {
                    kind: "openSource",
                    projects: content.openSource,
                });

                yield* p.expect(image(first.name)).toHaveAttribute("class", `${SETTLED} opacity-0`);
                yield* p.expect(Locator.text("GitHub OG image")).toExist();
                yield* p.mounted(
                    image(first.name),
                    AdoptImage,
                    ProjectCarouselMessage.CompletedAdoptImage({ src: firstSrc, failed: true }),
                );
                yield* p.expect(image(first.name)).toBeAbsent();
                yield* p
                    .expect(Locator.text(`Preview unavailable · Visit ${first.name}`))
                    .toExist();

                yield* p.click(button("Next project"));
                yield* p.mounted(
                    image(second.name),
                    AdoptImage,
                    ProjectCarouselMessage.CompletedAdoptImage({ src: secondSrc, failed: false }),
                );
                yield* p.expect(image(second.name)).toHaveAttribute("class", SETTLED);
                yield* p.expect(Locator.text("GitHub OG image")).toBeAbsent();

                yield* p.click(button("Previous project"));
                yield* p.expect(image(first.name)).toExist();
                yield* p
                    .expect(Locator.text(`Preview unavailable · Visit ${first.name}`))
                    .toBeAbsent();
            }),
        );
    });

    it("says nothing is deployed yet without projects", async () => {
        await play(
            Effect.gen(function* () {
                const p = yield* HtmlPlay.make(ProjectCarousel, { kind: "apps", projects: [] });

                yield* p.expect(Locator.text("Nothing deployed yet.")).toExist();
            }),
        );
    });
});
