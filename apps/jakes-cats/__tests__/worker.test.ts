/**
 * The Worker's request path against a fake `CATS` binding: what each page answers, and what it
 * forwards, before the browser ever runs. Vite loads the Worker, as in dev, so the page document
 * comes from `index.html`.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Component, Router } from "effect/ui";
import { HtmlServer } from "effect/ui/html";
import { createServer, type ViteDevServer } from "vite";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { AppNoDeps, EnterEntry, HeartPhoto, ReadHeart, RestoreScroll } from "../src/App.ts";
import { CommentWriter } from "../src/comments/services/CommentWriter.ts";
import type { DeckPayload, LeaderboardPayload, PhotoDetail } from "../src/domain/Contracts.ts";
import type * as PagesSource from "../src/entry.server.ts";
import { PhotoCountsFeed } from "../src/photos/services/PhotoCountsFeed.ts";
import { AppRoute, routerUrl } from "../src/routes.ts";
import { ScrollMemory } from "../src/scroll/services/ScrollMemory.ts";
import type * as WorkerSource from "../src/worker.ts";
import type { CatsWorkerEnv } from "../src/worker.ts";
import { comment, homeRoute, ID_A, ID_B, photoA, photoB } from "./fixtures.ts";

type WorkerModule = typeof WorkerSource;

type PagesModule = typeof PagesSource;

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const visitor = "jc_visitor=v1; Path=/; HttpOnly; Secure; SameSite=Lax";

let vite: ViteDevServer;

let worker: WorkerModule["default"];

let pages: PagesModule;

// A cold Vite transform of the whole app can take seconds while the rest of the suite runs.
beforeAll(async () => {
    vite = await createServer({
        root: appRoot,
        configFile: resolve(appRoot, "vite.config.ts"),
        logLevel: "silent",
        appType: "custom",
        server: { middlewareMode: true, hmr: false, ws: false },
    });
    // SAFETY: Vite loads these source modules, whose types these are.
    worker = ((await vite.ssrLoadModule("/src/worker.ts")) as WorkerModule).default;
    // SAFETY: as above.
    pages = (await vite.ssrLoadModule("/src/entry.server.ts")) as PagesModule;
}, 60_000);

afterAll(() => vite.close());

const fakeCats = (status: (path: string) => number = () => 200) => {
    const requests: Array<{ readonly url: string; readonly cookie: Option.Option<string> }> = [];

    const binding = {
        fetch: (request: Request) => {
            requests.push({
                url: request.url,
                cookie: Option.fromNullishOr(request.headers.get("cookie")),
            });

            const { pathname } = new URL(request.url);

            const json = (
                body: DeckPayload | LeaderboardPayload | PhotoDetail | { readonly message: string },
                code = status(pathname),
            ) =>
                Promise.resolve(
                    Response.json(body, { status: code, headers: { "set-cookie": visitor } }),
                );

            if (pathname === "/api/deck") return json({ photos: [photoA, photoB] });

            if (pathname === "/api/top") return json({ entries: [{ rank: 1, photo: photoB }] });

            if (pathname === `/api/photo/${ID_A}`)
                return json({ photo: photoA, comments: [comment(1, "So <fluffy> & soft")] });

            return json({ message: "Unknown photo" }, 404);
        },
    };

    return { binding, requests };
};

/** A backend that answers every call with `respond`. */
const answering = (respond: () => Response) => ({
    binding: { fetch: () => Promise.resolve(respond()) },
});

/**
 * The page response for the app rendered over `scroll` and `http`: the root needs `scroll`, and
 * the pages fetch through `http`.
 */
const renderedResponse = async (
    scroll: Layer.Layer<ScrollMemory>,
    http: HttpClient.HttpClient = HttpClient.make(() => Effect.die("unused")),
) => {
    const app = AppNoDeps.pipe(
        Component.provide(
            Layer.mergeAll(
                HeartPhoto.toLayer(() => Effect.die("unused")),
                ReadHeart.toLayer(() => Effect.die("unused")),
                RestoreScroll.toLayer(() => Effect.void),
                EnterEntry.toLayer(() => Effect.void),
                Layer.succeed(PhotoCountsFeed, { watch: () => Stream.empty }),
                Layer.succeed(CommentWriter, { post: () => Effect.die("unused") }),
                scroll,
            ),
        ),
    );

    const rendered = await Effect.runPromise(
        HtmlServer.renderToHtml(app, { route: homeRoute }).pipe(
            Effect.provide([
                Router.static({ routes: AppRoute, url: "/" }),
                Layer.succeed(HttpClient.HttpClient, http),
            ]),
        ),
    );

    return {
        rendered,
        response: pages.pageResponse(rendered, {
            cookies: [visitor],
            vary: Option.none(),
            document: () => "unused",
        }),
    };
};

const send = (request: Request, cats: { readonly binding: CatsWorkerEnv["CATS"] } = fakeCats()) =>
    worker.fetch(request, { CATS: cats.binding });

const get = (
    path: string,
    cats: { readonly binding: CatsWorkerEnv["CATS"] } = fakeCats(),
    method = "GET",
) =>
    send(
        new Request(`https://jakes.cat${path}`, { method, headers: { cookie: "jc_visitor=v1" } }),
        cats,
    );

describe("the Cats Worker", () => {
    it("renders each page per request with the visitor's cookie and no caching", async () => {
        const cats = fakeCats();
        const response = await get("/", cats);

        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("set-cookie")).toBe(visitor);
        expect(cats.requests).toEqual([
            { url: "https://jakes.cat/api/deck", cookie: Option.some("jc_visitor=v1") },
        ]);

        const html = await response.text();

        // The app is the body's first element, which the browser hydrates.
        expect(html).toMatch(/<body>\s*<!--\[\/App--><div class="bg-cream/u);
        expect(html).toContain('id="cats-app"');
        expect(html).toContain("data-deck-current");
        expect(html).toContain('<script type="application/json" id="state">');
        expect(html).toContain('<script type="module" src="/src/main.ts"></script>');
    });

    it("writes the shared head tags and the photo's own social image", async () => {
        const html = await (await get(`/photos/${ID_A}`)).text();
        // The formatter wraps long tags in `index.html`; attribute order and values are what count.
        const head = html.slice(0, html.indexOf("</head>")).replaceAll(/\s+/gu, " ");

        for (const tag of [
            '<html lang="en"',
            '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"',
            '<meta name="description" content="Swipe through Jake&#39;s cat photos, heart the good ones, and leave a note."',
            '<meta name="theme-color" content="#faf3ea" media="(prefers-color-scheme: light)"',
            '<meta name="theme-color" content="#171310" media="(prefers-color-scheme: dark)"',
            '<meta property="og:title" content="Jake\'s Cats"',
            '<meta property="og:type" content="website"',
            '<meta name="twitter:card" content="summary_large_image"',
            'rel="icon" type="image/webp" href="https://assets.artisann.dev/portfolio/',
            `<meta property="og:url" content="https://jakes.cat/photos/${ID_A}"`,
            `<meta property="og:image" content="${photoA.url}"`,
            '<meta property="og:image:alt" content="A cat"',
            `<meta name="twitter:image" content="${photoA.url}"`,
            '<meta name="twitter:image:alt" content="A cat"',
        ])
            expect(head).toContain(tag);

        expect(head).toMatch(/<title[^>]*>A cat · Jake's Cats<\/title>/u);
        // Comment text stays text.
        expect(html).toContain("So &lt;fluffy&gt; &amp; soft");
        // Once in the markup, once in the query cache the browser reads instead of fetching.
        expect(html.split("fluffy")).toHaveLength(3);
    });

    it("answers 404 for unknown paths and missing photos, and 503 when the backend fails", async () => {
        const unknown = await get("/nope");

        expect(unknown.status).toBe(404);
        expect(await unknown.text()).toContain("That cat wandered off.");

        const missing = await get(`/photos/${ID_B}`);

        expect(missing.status).toBe(404);
        expect(missing.headers.get("set-cookie")).toBe(visitor);
        expect(await missing.text()).toContain("That cat wandered off.");

        const napping = await get(
            "/top",
            fakeCats(() => 500),
        );

        expect(napping.status).toBe(503);
        expect(napping.headers.get("cache-control")).toBe("private, no-store");
        expect(await napping.text()).toContain("The leaderboard is napping.");
    });

    it("loads the leaderboard and photo pages from trailing-slash URLs", async () => {
        const cats = fakeCats();
        const top = await get("/top/", cats);
        const photo = await get(`/photos/${ID_A}/`, cats);

        expect(top.status).toBe(200);
        expect(await top.text()).toContain("Top cats");
        expect(photo.status).toBe(200);
        expect(await photo.text()).toContain("fluffy");
        expect(cats.requests.map(({ url }) => url)).toEqual([
            "https://jakes.cat/api/top",
            `https://jakes.cat/api/photo/${ID_A}`,
        ]);
    });

    it("renders an id outside the snowflake pattern as not found without a request", async () => {
        const cats = fakeCats();
        const page = await get("/photos/12", cats);

        expect(page.status).toBe(404);
        expect(await page.text()).toContain("That cat wandered off.");
        expect(cats.requests).toEqual([]);
    });

    it("answers asset misses and non-page fetches with a bare 404 without loading a page", async () => {
        const cats = fakeCats();

        const fetchPage = (path: string, headers: Record<string, string>) =>
            send(new Request(`https://jakes.cat${path}`, { headers }), cats);

        const stale = await fetchPage("/assets/app-0.js", { accept: "*/*" });

        expect(stale.status).toBe(404);
        expect(stale.headers.get("vary")).toBeNull();
        expect(await stale.text()).toBe("");

        const json = await fetchPage("/top", { accept: "application/json" });

        expect(json.status).toBe(404);
        expect(json.headers.get("vary")).toBe("Accept, Sec-Fetch-Dest");
        expect(await json.text()).toBe("");

        const script = await fetchPage(`/photos/${ID_A}`, {
            accept: "*/*",
            "sec-fetch-dest": "script",
        });

        expect(script.status).toBe(404);
        expect(script.headers.get("vary")).toBe("Sec-Fetch-Dest");

        const refused = await fetchPage("/top", { accept: "text/html;q=0, */*" });

        expect(refused.status).toBe(404);
        expect(cats.requests).toEqual([]);

        // The home page renders whatever the request asks for, as before.
        const home = await fetchPage("/", { accept: "application/json" });

        expect(home.status).toBe(200);
        expect(home.headers.get("vary")).toBeNull();

        const page = await fetchPage("/top", {
            accept: 'text/html;profile="a,b", application/json',
            "sec-fetch-dest": "document",
        });

        expect(page.status).toBe(200);
        expect(page.headers.get("vary")).toBe("Accept, Sec-Fetch-Dest");
        expect(cats.requests.map(({ url }) => url)).toEqual([
            "https://jakes.cat/api/deck",
            "https://jakes.cat/api/top",
        ]);
    });

    it("ignores the search, and the browser's Router starts where the Worker rendered", async () => {
        const query = await get("/top?q=%");

        expect(query.status).toBe(200);
        expect(await query.text()).toContain("Top cats");
        // The Router would read `?q=%` as the 404, so the browser drops it before starting.
        expect(routerUrl("/top", "?q=%")).toBe("/top");
        expect(AppRoute.resolve(routerUrl("/top", "?q=%"))).toEqual(AppRoute.resolve("/top"));
        expect(routerUrl("/top", "?utm_source=x")).toBe("/top?utm_source=x");
        expect(routerUrl("/nope", "?q=%")).toBe("/nope?q=%");

        // A malformed path escape gets the 404, and the browser's Router starts on that same page.
        const escape = await get("/photos/%zz");

        expect(escape.status).toBe(404);
        expect(await escape.text()).toContain("That cat wandered off.");
        expect(routerUrl("/photos/%zz", "")).toBe("/photos/%zz");
        expect(AppRoute.parse("/photos/%zz")).toEqual(
            Option.some(AppRoute.NotFound({ params: { "*": "photos/%zz" } })),
        );
    });

    it("answers a bare 500 when the app itself fails to render", async () => {
        const { rendered, response } = await renderedResponse(
            Layer.effect(ScrollMemory, Effect.die(new Error("secret cause"))),
        );

        expect(rendered.model).toBeUndefined();

        expect(response.status).toBe(500);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("set-cookie")).toBe(visitor);

        const body = await response.text();

        expect(body).toContain("Something went wrong showing this page.");
        expect(body).not.toContain("secret cause");
        expect(body).not.toContain('id="state"');
    });

    it("answers a bare 500 when the page below a working root fails", async () => {
        const { rendered, response } = await renderedResponse(
            Layer.succeed(ScrollMemory, {
                track: Stream.never,
                enter: Effect.void,
                restore: () => Effect.void,
            }),
            // Every page's `CatsApi` fails to build on this client; the root builds no `CatsApi`.
            new Proxy(
                HttpClient.make(() => Effect.die("unused")),
                {
                    get: () => {
                        throw new Error("secret cause");
                    },
                },
            ),
        );

        // The root rendered; the home page below it did not.
        expect(rendered.model).toMatchObject({ route: homeRoute });
        expect(rendered.failures.map(({ path }) => path)).toEqual(["/App/HomePage[0]"]);

        expect(response.status).toBe(500);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(response.headers.get("set-cookie")).toBe(visitor);

        const body = await response.text();

        expect(body).toContain("Something went wrong showing this page.");
        expect(body).not.toContain("secret cause");
    });

    it("answers 503 when the backend's answer doesn't decode", async () => {
        const emptyLeaderboard = await get(
            "/top",
            answering(() => Response.json({}, { headers: { "set-cookie": visitor } })),
        );

        expect(emptyLeaderboard.status).toBe(503);
        expect(emptyLeaderboard.headers.get("set-cookie")).toBe(visitor);
        expect(emptyLeaderboard.headers.get("cache-control")).toBe("private, no-store");
        expect(await emptyLeaderboard.text()).toContain("The leaderboard is napping.");

        const malformed = await get(
            `/photos/${ID_A}`,
            answering(
                () =>
                    new Response("{", {
                        headers: { "content-type": "application/json" },
                    }),
            ),
        );

        expect(malformed.status).toBe(503);
        expect(await malformed.text()).toContain("Try again");
    });

    it("forwards /api requests to the backend untouched, before any rendering", async () => {
        const cats = fakeCats();

        const response = await send(
            new Request("https://jakes.cat/api/hearts", { method: "POST", body: "{}" }),
            cats,
        );

        expect(response.status).toBe(404);
        expect(response.headers.get("set-cookie")).toBe(visitor);
        expect(cats.requests.map(({ url }) => url)).toEqual(["https://jakes.cat/api/hearts"]);
    });

    it("refuses other methods on pages and answers HEAD without a body", async () => {
        const post = await get("/", fakeCats(), "POST");

        expect(post.status).toBe(405);
        expect(post.headers.get("allow")).toBe("GET, HEAD");

        const head = await get("/top", fakeCats(), "HEAD");

        expect(head.status).toBe(200);
        expect(head.headers.get("set-cookie")).toBe(visitor);
        expect(await head.text()).toBe("");
    });

    it("links the source stylesheet and the Vite client in the dev document", async () => {
        const html = await (await get("/")).text();
        const head = html.slice(0, html.indexOf("</head>"));

        expect(head).toContain('<link rel="stylesheet" href="/src/styles.css"');
        expect(head).toContain('<script type="module" src="/@vite/client"></script>');
    });
});
