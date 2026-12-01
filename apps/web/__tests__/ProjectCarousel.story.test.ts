import { Story } from "@effect/ui/testing";
import { Effect, Option, type Scope } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { projectImageSource } from "../src/lib/project-image.ts";
import {
    ProjectCarousel,
    ProjectCarouselMessage,
    type ProjectCarouselProps,
} from "../src/widgets/components/ProjectCarousel.ts";
import { content } from "./portfolio-fixtures.ts";

const props: ProjectCarouselProps = { kind: "openSource", projects: content.openSource };

const [first, second] = content.openSource;

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(Effect.scoped(effect));

describe("ProjectCarousel", () => {
    it("wraps around in both directions", () =>
        run(
            Effect.gen(function* () {
                const s = yield* Story.make(ProjectCarousel, props);

                s.send(ProjectCarouselMessage.ClickedPreviousProject());
                expect(s.model).toMatchObject({ selectedId: second?.id, direction: -1 });
                s.send(ProjectCarouselMessage.ClickedNextProject());
                expect(s.model).toMatchObject({ selectedId: first?.id, direction: 1 });
            }),
        ));

    it("retries a failed preview when the carousel returns to it", () =>
        run(
            Effect.gen(function* () {
                if (first === undefined) throw new Error("fixture needs a preview image");
                const src = Option.getOrThrow(projectImageSource(first));

                const s = yield* Story.make(ProjectCarousel, props);

                s.send(ProjectCarouselMessage.CompletedAdoptImage({ src, failed: true }));
                expect(s.model.failedImages).toEqual([src]);
                s.send(ProjectCarouselMessage.ClickedNextProject());
                expect(s.model.failedImages).toEqual([src]);
                s.send(ProjectCarouselMessage.ClickedPreviousProject());
                expect(s.model).toMatchObject({ selectedId: first?.id, failedImages: [] });
            }),
        ));

    it("records each settled image once, loaded or failed", () =>
        run(
            Effect.gen(function* () {
                const s = yield* Story.make(ProjectCarousel, props);

                s.send(
                    ProjectCarouselMessage.CompletedAdoptImage({ src: "/a.png", failed: false }),
                );
                s.send(
                    ProjectCarouselMessage.CompletedAdoptImage({ src: "/a.png", failed: false }),
                );
                s.send(ProjectCarouselMessage.CompletedAdoptImage({ src: "/b.png", failed: true }));
                s.send(ProjectCarouselMessage.CompletedAdoptImage({ src: "/b.png", failed: true }));
                expect(s.model.loadedImages).toEqual(["/a.png"]);
                expect(s.model.failedImages).toEqual(["/b.png"]);
            }),
        ));
});
