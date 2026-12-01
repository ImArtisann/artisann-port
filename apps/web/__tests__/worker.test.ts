/**
 * The Worker's request path against a fake `PORTFOLIO` binding: what it forwards, what it
 * renders, and what it refuses, before the browser ever runs.
 */
import { createServer as createHttpServer, get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SITE_CONTENT, SiteContent } from "@artisann-port/portfolio-domain/content";
import * as Schema from "effect/Schema";
import { createServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { handlePortfolioRequest, type ClientAssets, type DocumentSettings } from "../src/ssr.ts";

const appRoot = fileURLToPath(new URL("..", import.meta.url));
const ORIGIN = "https://www.artisann.dev";
const assets: ClientAssets = {
    entryScript: "/assets/app-1.js",
    stylesheets: ["/assets/app-1.css"],
    modulePreloads: [],
    headScripts: [],
};
const settings: DocumentSettings = { traksSiteKey: "", assetsHost: "" };
const DevAssetsModule = Schema.Struct({
    default: Schema.Struct({
        entryScript: Schema.String,
        stylesheets: Schema.Array(Schema.String),
        modulePreloads: Schema.Array(Schema.String),
        headScripts: Schema.Array(Schema.String),
    }),
});
const content: SiteContent = {
    ...DEFAULT_SITE_CONTENT,
    records: { bench: 341, squat: 497, deadlift: 539 },
    updatedAt: "2026-11-01T00:00:00.000Z",
};

/** The content API the page loads once per isolate; nothing else may be fetched. */
const contentReads: Array<string> = [];
beforeAll(() => {
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname !== "/api/content")
            return Promise.reject(new Error(`unexpected fetch of ${url.href}`));
        contentReads.push(url.href);
        return Promise.resolve(Response.json(Schema.encodeSync(SiteContent)(content)));
    });
});
afterAll(() => vi.unstubAllGlobals());

const fakePortfolio = () => {
    const received: Array<Request> = [];
    const binding = {
        fetch: (request: Request) => {
            received.push(request);
            return Promise.resolve(
                new Response("from the backend", { status: 202, headers: { "x-backend": "1" } }),
            );
        },
    };
    return { binding, received };
};

const send = (
    path: string,
    init: RequestInit = {},
    portfolio = fakePortfolio(),
    client: ClientAssets = assets,
) =>
    handlePortfolioRequest(
        new Request(`${ORIGIN}${path}`, init),
        { PORTFOLIO: portfolio.binding },
        client,
        settings,
    );

describe("the portfolio Worker", () => {
    it("forwards the backend's paths to PORTFOLIO untouched, whatever the method", async () => {
        for (const request of [
            new Request(`${ORIGIN}/api`),
            new Request(`${ORIGIN}/api/content`),
            new Request(`${ORIGIN}/api/domain`),
            new Request(`${ORIGIN}/api/notes`, { method: "POST", body: "{}" }),
            new Request(`${ORIGIN}/api/writer/photos`, { method: "DELETE" }),
            new Request(`${ORIGIN}/presence`),
            new Request(`${ORIGIN}/projects/blocky/og-image?v=1`),
        ]) {
            const portfolio = fakePortfolio();
            const response = await handlePortfolioRequest(
                request,
                { PORTFOLIO: portfolio.binding },
                assets,
                settings,
            );
            expect(response.status).toBe(202);
            expect(response.headers.get("x-backend")).toBe("1");
            expect(await response.text()).toBe("from the backend");
            expect(portfolio.received).toEqual([request]);
            expect(portfolio.received[0]).toBe(request);
        }
    });

    it("keeps lookalike paths away from the backend", async () => {
        for (const path of ["/apix", "/presence/x", "/projects/blocky", "/projects/a/og-image/b"]) {
            const portfolio = fakePortfolio();
            const response = await send(path, {}, portfolio);
            expect(response.status).toBe(404);
            expect(portfolio.received).toEqual([]);
        }
    });

    it("renders / from the content loaded once per isolate, and answers HEAD without a body", async () => {
        const portfolio = fakePortfolio();
        const response = await send("/", {}, portfolio);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("vary")).toBeNull();
        const html = await response.text();
        expect(html.startsWith('<!doctype html>\n<html class="dark" lang="en"')).toBe(true);
        for (const record of ["341", "497", "539"]) expect(html).toContain(record);
        expect(html).toContain('data-portfolio-section="page-grid"');
        expect(html).toContain('<link rel="stylesheet" crossorigin href="/assets/app-1.css">');
        expect(html).toContain(
            '<script type="module" crossorigin src="/assets/app-1.js"></script>',
        );
        expect(html).toContain('<script type="application/json" id="state">');
        const head = await send("/", { method: "HEAD" }, portfolio);
        expect(head.status).toBe(200);
        expect(head.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(await head.text()).toBe("");
        expect(contentReads).toEqual(["https://presence.artisann.dev/api/content"]);
        expect(portfolio.received).toEqual([]);
    });

    it("answers every other path with 404 and other methods on / with 405", async () => {
        const unknown = await send("/nope");
        expect(unknown.status).toBe(404);
        expect(unknown.headers.get("vary")).toBe("Accept, Sec-Fetch-Dest");
        expect(await unknown.text()).toBe("Not found");
        const index = await send("/index.html");
        expect(index.status).toBe(404);
        expect(index.headers.get("vary")).toBeNull();
        expect(await index.text()).toBe("Not found");
        const headUnknown = await send("/nope", { method: "HEAD" });
        expect(headUnknown.status).toBe(404);
        expect(await headUnknown.text()).toBe("");

        const post = await send("/", { method: "POST", body: "{}" });
        expect(post.status).toBe(405);
        expect(post.headers.get("allow")).toBe("GET, HEAD");
        expect(await post.text()).toBe("Method not allowed");
        expect((await send("/", { method: "PUT", body: "{}" })).status).toBe(405);
        // The path is checked before the method.
        const postUnknown = await send("/nope", { method: "POST", body: "{}" });
        expect(postUnknown.status).toBe(404);
        expect(postUnknown.headers.get("vary")).toBeNull();
        expect(await postUnknown.text()).toBe("Not found");
    });

    it("answers asset misses and non-page fetches with a bare 404", async () => {
        const stale = await send("/assets/app-0.js", { headers: { accept: "*/*" } });
        expect(stale.status).toBe(404);
        expect(stale.headers.get("vary")).toBeNull();
        expect(await stale.text()).toBe("");
        const image = await send("/nope", { headers: { "sec-fetch-dest": "image" } });
        expect(image.status).toBe(404);
        expect(image.headers.get("vary")).toBe("Sec-Fetch-Dest");
        expect(await image.text()).toBe("");
        const json = await send("/nope", { headers: { accept: "application/json" } });
        expect(json.status).toBe(404);
        expect(json.headers.get("vary")).toBe("Accept, Sec-Fetch-Dest");
        expect(await json.text()).toBe("");
        // The home page renders whatever the request asks for, as the static asset is served.
        expect((await send("/", { headers: { accept: "application/json" } })).status).toBe(200);
    });

    it("links the source stylesheet and the Vite client in the dev document", async () => {
        const server = await createServer({
            root: appRoot,
            configFile: resolve(appRoot, "vite.config.ts"),
            logLevel: "silent",
            server: { middlewareMode: true, hmr: false, ws: false },
        });
        try {
            const loaded = Schema.decodeUnknownSync(DevAssetsModule)(
                await server.ssrLoadModule("virtual:portfolio/client-assets"),
            );
            const html = await (await send("/", {}, fakePortfolio(), loaded.default)).text();
            const head = html.slice(0, html.indexOf("</head>"));
            expect(head).toContain('<link rel="stylesheet" crossorigin href="/src/styles.css">');
            expect(head).toContain('<script type="module" src="/@vite/client"></script>');
            expect(html).toContain(
                '<script type="module" crossorigin src="/src/entry.ts"></script>',
            );
        } finally {
            await server.close();
        }
    });

    it("leaves / to Alchemy's Cloudflare plugin under alchemy dev", async () => {
        vi.stubEnv("ALCHEMY_CLOUDFLARE_VITE_INJECTED", "1");
        const vite = await createServer({
            root: appRoot,
            configFile: resolve(appRoot, "vite.config.ts"),
            logLevel: "silent",
            server: { middlewareMode: true, hmr: false, ws: false },
        });
        const http = createHttpServer(vite.middlewares);
        try {
            const listening = Promise.withResolvers<void>();
            http.listen(0, "127.0.0.1", listening.resolve);
            await listening.promise;
            // Nothing in this Vite answers it: the injected plugin's Worker proxy would.
            expect(await statusOf(http, "/")).toBe(404);
        } finally {
            http.close();
            await vite.close();
            vi.unstubAllEnvs();
        }
    });
});

const statusOf = (server: Server, path: string) => {
    const status = Promise.withResolvers<number | undefined>();
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    get({ host: "127.0.0.1", port, path, headers: { accept: "text/html" } }, (response) => {
        response.resume();
        status.resolve(response.statusCode);
    }).on("error", status.reject);
    return status.promise;
};
