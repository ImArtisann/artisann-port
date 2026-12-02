import { TurnstileSiteKey } from "#domain/Challenge";
import { DEFAULT_SITE_CONTENT, SiteContent } from "@artisann-port/portfolio-domain/content";
import { TestAnimationFrames, TestMediaQueries } from "@effect/ui/html/testing";
import { TestHost } from "@effect/ui/testing";
import { Effect, Layer, Option, Schema, type Scope } from "effect";
import * as UrlParams from "effect/http/UrlParams";
import { TestClock } from "effect/testing";
import { vi } from "vite-plus/test";
import type { PortfolioPageProps } from "../src/PortfolioPage.ts";
import { scriptedHttp } from "./scripted-http.ts";

export const content: SiteContent = {
    ...DEFAULT_SITE_CONTENT,
    records: { bench: 331, squat: 487, deadlift: 529 },
    apps: [
        {
            id: "published-app",
            name: "Published app",
            description: "An owner-edited project.",
            url: "https://editor.so",
            ogImageHosts: [],
        },
    ],
    openSource: [
        {
            id: "published-source",
            name: "Published source",
            description: "An owner-edited repository.",
            url: "https://github.com/ImArtisann/published",
        },
        {
            id: "second-source",
            name: "Second source",
            description: "Another owner-edited repository.",
            url: "https://github.com/ImArtisann/second",
        },
    ],
    facts: [{ id: "published-fact", icon: "cats", label: "A published personal fact" }],
    socials: [
        {
            id: "published-social",
            icon: "github",
            label: "Published social",
            url: "https://github.com/ImArtisann",
        },
    ],
    experience: [
        {
            id: "published-job",
            company: "Published company",
            years: "2024 — Present",
            title: "Published role",
        },
    ],
    uses: {
        software: [{ label: "Published editor" }],
        hardware: [{ label: "Published keyboard" }],
        languages: [{ label: "Published language" }],
    },
    notes: [
        {
            id: "published-note",
            name: "A visitor",
            body: "<script>alert('not markup')</script>",
            submittedAt: "2026-09-09T00:00:00.000Z",
            approvedAt: "2026-09-10T00:00:00.000Z",
        },
    ],
    updatedAt: "2026-09-10T00:00:00.000Z",
};

export const props: PortfolioPageProps = {
    initialContent: content,
    year: 2026,
    siteKey: TurnstileSiteKey.make(""),
    composerEnabled: false,
};

/**
 * The page's backend with nothing settled: the content API answers `read`, every photo listing
 * is empty, GitHub and weather reads wait, and nothing may be sent.
 */
export const pendingHttp = (read: Effect.Effect<SiteContent> = Effect.never) =>
    scriptedHttp((request) => {
        switch (request.url) {
            case "/api/content":
                return read.pipe(
                    Effect.flatMap(Schema.encodeEffect(SiteContent)),
                    Effect.orDie,
                    Effect.map((body) => Response.json(body)),
                );
            case "/api/photos":
                return Effect.succeed(
                    Response.json({
                        tag: Option.getOrUndefined(UrlParams.getFirst(request.urlParams, "tag")),
                        photos: [],
                        nextCursor: null,
                    }),
                );
            case "/api/notes":
                return Effect.die("no note is sent here");
            default:
                return Effect.never;
        }
    });

/** A WebSocket that never opens, so the live presence stays connecting. */
class ClosedSocket extends EventTarget {
    readyState = 0;
    binaryType = "blob";

    close() {
        this.readyState = 3;
    }
}

/** The document the theme Commands read and write, and a page origin with no live server. */
export const stubBrowser = () => {
    const classes = new Set(["dark"]);

    vi.stubGlobal("document", {
        documentElement: {
            classList: {
                contains: (name: string) => classes.has(name),
                toggle: (name: string, on: boolean) =>
                    on ? classes.add(name) : classes.delete(name),
            },
        },
        querySelector: () => null,
    });
    vi.stubGlobal("location", new URL("https://www.artisann.dev/"));
    vi.stubGlobal("WebSocket", ClosedSocket);

    return classes;
};

type PlayServices =
    | TestHost.TestHost
    | TestMediaQueries.TestMediaQueries
    | TestAnimationFrames.TestAnimationFrames
    | Scope.Scope;

/** Runs a Play on the test host, with the test clock, media queries and animation frames. */
export const play = <A, E>(effect: Effect.Effect<A, E, PlayServices>) =>
    Effect.runPromise(
        effect.pipe(
            Effect.scoped,
            Effect.provide(
                Layer.mergeAll(TestMediaQueries.layer, TestAnimationFrames.layer).pipe(
                    Layer.provideMerge(
                        TestHost.layer().pipe(Layer.provideMerge(TestClock.layer())),
                    ),
                ),
            ),
        ),
    );
