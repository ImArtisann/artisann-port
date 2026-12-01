/**
 * The Worker's request path against a fake `CATS` binding: what each page answers, and what it
 * forwards, before the browser ever runs.
 */
import { describe, expect, it } from "vite-plus/test";
import type { DeckPayload, LeaderboardPayload, PhotoDetail } from "../src/contracts.ts";
import { handleCatsRequest, type ClientAssets } from "../src/ssr.ts";
import { comment, ID_A, ID_B, photoA, photoB } from "./app-fixtures.ts";

const assets: ClientAssets = {
    entryScript: "/assets/app-1.js",
    stylesheets: ["/assets/app-1.css"],
    modulePreloads: [],
};
const visitor = "jc_visitor=v1; Path=/; HttpOnly; Secure; SameSite=Lax";

const fakeCats = (status: (path: string) => number = () => 200) => {
    const requests: Array<{ readonly url: string; readonly cookie: string | null }> = [];
    const binding = {
        fetch: async (input: RequestInfo | URL) => {
            const request = input instanceof Request ? input : new Request(input);
            requests.push({ url: request.url, cookie: request.headers.get("cookie") });
            const { pathname } = new URL(request.url);
            const json = (
                body: DeckPayload | LeaderboardPayload | PhotoDetail | { readonly message: string },
                code = status(pathname),
            ) => Response.json(body, { status: code, headers: { "set-cookie": visitor } });
            if (pathname === "/api/deck") return json({ photos: [photoA, photoB] });
            if (pathname === "/api/top") return json({ entries: [{ rank: 1, photo: photoB }] });
            if (pathname === `/api/photo/${ID_A}`)
                return json({ photo: photoA, comments: [comment(1, "So <fluffy> & soft")] });
            return json({ message: "Unknown photo" }, 404);
        },
    };
    return { binding, requests };
};

const get = (path: string, cats = fakeCats(), method = "GET") =>
    handleCatsRequest(
        new Request(`https://jakes.cat${path}`, { method, headers: { cookie: "jc_visitor=v1" } }),
        { CATS: cats.binding },
        assets,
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
            { url: "https://jakes.cat/api/deck", cookie: "jc_visitor=v1" },
        ]);
        const html = await response.text();
        expect(html).toContain('id="cats-app"');
        expect(html).toContain("data-deck-current");
        expect(html).toContain('<script type="application/json" id="state">');
        expect(html).toContain(
            '<script type="module" crossorigin src="/assets/app-1.js"></script>',
        );
        expect(html).toContain('<link rel="stylesheet" crossorigin href="/assets/app-1.css">');
    });

    it("writes the shared head tags and the photo's own social image", async () => {
        const html = await (await get(`/photos/${ID_A}`)).text();
        const head = html.slice(0, html.indexOf("</head>"));
        for (const tag of [
            '<html lang="en"',
            '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
            '<meta name="description" content="Swipe through Jake&#39;s cat photos, heart the good ones, and leave a note.">',
            '<meta name="theme-color" content="#faf3ea" media="(prefers-color-scheme: light)">',
            '<meta name="theme-color" content="#171310" media="(prefers-color-scheme: dark)">',
            '<meta property="og:title" content="Jake\'s Cats">',
            '<meta property="og:type" content="website">',
            '<meta name="twitter:card" content="summary_large_image">',
            '<link rel="icon" type="image/webp" href="https://assets.artisann.dev/portfolio/',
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
    });

    it("answers 404 for unknown paths and missing photos, and 503 when the backend fails", async () => {
        const unknown = await get("/nope");
        expect(unknown.status).toBe(404);
        expect(await unknown.text()).toContain("That cat wandered off.");
        const missing = await get(`/photos/${ID_B}`);
        expect(missing.status).toBe(404);
        expect(missing.headers.get("set-cookie")).toBe(visitor);
        const napping = await get(
            "/top",
            fakeCats(() => 500),
        );
        expect(napping.status).toBe(503);
        expect(napping.headers.get("cache-control")).toBe("private, no-store");
        expect(await napping.text()).toContain("The leaderboard is napping.");
    });

    it("forwards /api requests to the backend untouched, before any rendering", async () => {
        const cats = fakeCats();
        const response = await handleCatsRequest(
            new Request("https://jakes.cat/api/hearts", { method: "POST", body: "{}" }),
            { CATS: cats.binding },
            assets,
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
});
