/**
 * The Worker's request path against a fake `PORTFOLIO` binding, loaded through the app's Vite
 * config as the dev server loads it: what it forwards, what it renders, and what it refuses.
 */
import {
    createServer as createHttpServer,
    request as httpRequest,
    type IncomingHttpHeaders,
    type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SITE_CONTENT, SiteContent } from "@artisann-port/portfolio-domain/content";
import * as Schema from "effect/Schema";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type * as WorkerModule from "../src/worker.ts";

const appRoot = fileURLToPath(new URL("..", import.meta.url));

const ORIGIN = "https://www.artisann.dev";

const content: SiteContent = {
    ...DEFAULT_SITE_CONTENT,
    records: { bench: 341, squat: 497, deadlift: 539 },
    updatedAt: "2026-11-01T00:00:00.000Z",
};

/** The content API the page loads once per server; nothing else may be fetched. */
const contentReads: Array<string> = [];

let vite: ViteDevServer;

let worker: typeof WorkerModule;

const devServer = () =>
    createServer({
        root: appRoot,
        configFile: resolve(appRoot, "vite.config.ts"),
        logLevel: "silent",
        server: { middlewareMode: true, hmr: false, ws: false },
    });

beforeAll(async () => {
    vi.stubGlobal("fetch", (input: string | URL) => {
        const url = new URL(input);

        if (url.pathname !== "/api/content")
            return Promise.reject(new Error(`unexpected fetch of ${url.href}`));
        contentReads.push(url.href);

        return Promise.resolve(Response.json(Schema.encodeSync(SiteContent)(content)));
    });
    vite = await devServer();
    // SAFETY: Vite loads `src/worker.ts` itself, with the module type it declares.
    worker = (await vite.ssrLoadModule("/src/worker.ts")) as typeof WorkerModule;
    // Vite transforms the whole app on this first load.
}, 120_000);

afterAll(async () => {
    await vite.close();
    vi.unstubAllGlobals();
});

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

const send = (path: string, init: RequestInit = {}, portfolio = fakePortfolio()) =>
    worker.default.fetch(new Request(`${ORIGIN}${path}`, init), { PORTFOLIO: portfolio.binding });

const listen = async (handler: ViteDevServer["middlewares"]) => {
    const http = createHttpServer(handler);
    const listening = Promise.withResolvers<void>();

    http.listen(0, "127.0.0.1", listening.resolve);
    await listening.promise;

    return http;
};

interface DevResponse {
    readonly status: number;
    readonly headers: IncomingHttpHeaders;
    readonly body: string;
}

const devRequest = (
    server: Server,
    path: string,
    method = "GET",
    headers: Readonly<Record<string, string>> = { accept: "text/html" },
) => {
    const answer = Promise.withResolvers<DevResponse>();
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;

    httpRequest({ host: "127.0.0.1", port, path, method, headers }, (response) => {
        let body = "";

        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
            body += chunk;
        });
        response.on("end", () =>
            answer.resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
        );
    })
        .on("error", answer.reject)
        .end();

    return answer.promise;
};

/** The title is the head's only one, before the canonical link and `og:url`, as crawlers read it. */
const expectTitleFirst = (html: string) => {
    const titles = html.match(/<title[\s>]/gu) ?? [];
    const title = html.indexOf("<title>Artisann | Developer &amp; Automation Architect</title>");

    expect(titles).toHaveLength(1);
    expect(title).toBeGreaterThan(-1);
    expect(title).toBeLessThan(html.indexOf('<link rel="canonical"'));
    expect(html.indexOf('<link rel="canonical"')).toBeLessThan(
        html.indexOf('<meta property="og:url"'),
    );
};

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

            const response = await worker.default.fetch(request, {
                PORTFOLIO: portfolio.binding,
            });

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

    it("renders / from the content loaded once per server, and answers HEAD without a body", async () => {
        const portfolio = fakePortfolio();
        const response = await send("/", {}, portfolio);

        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("vary")).toBeNull();
        const html = await response.text();

        expect(html.startsWith("<!doctype html>")).toBe(true);
        expect(html).toMatch(/<html lang="en"[^>]* class="dark">/u);

        for (const record of ["341", "497", "539"]) expect(html).toContain(record);
        expect(html).toContain("<studio-scene");
        expect(html).toContain('aria-label="Studio destinations"');
        expect(html).toContain('<script type="application/json" id="state">');
        expectTitleFirst(html);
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
});

describe("the dev server", () => {
    it("serves / with the source stylesheet, the Vite client and the browser entry", async () => {
        const http = await listen(vite.middlewares);

        try {
            const page = await devRequest(http, "/");

            expect(page.status).toBe(200);
            expect(page.body).toContain('<link rel="stylesheet" href="/src/styles.css" />');
            expect(page.body).toContain('<script type="module" src="/@vite/client"></script>');
            expect(page.body).toContain('<script type="module" src="/src/main.ts"></script>');
            expect(page.body).toContain("<studio-scene");
            expectTitleFirst(page.body);
        } finally {
            http.close();
        }
    });

    it("answers methods and misses as the Worker does", async () => {
        const http = await listen(vite.middlewares);

        try {
            const post = await devRequest(http, "/", "POST");

            expect(post.status).toBe(405);
            expect(post.headers.allow).toBe("GET, HEAD");
            expect(post.body).toBe("Method not allowed");
            const unknown = await devRequest(http, "/nope");

            expect(unknown.status).toBe(404);
            expect(unknown.headers.vary).toBe("Accept, Sec-Fetch-Dest");
            expect(unknown.body).toBe("Not found");
            const image = await devRequest(http, "/nope", "GET", { "sec-fetch-dest": "image" });

            expect(image.status).toBe(404);
            expect(image.headers.vary).toBe("Sec-Fetch-Dest");
            expect(image.body).toBe("");
            const head = await devRequest(http, "/", "HEAD");

            expect(head.status).toBe(200);
            expect(head.headers["content-type"]).toBe("text/html; charset=utf-8");
            expect(head.body).toBe("");
        } finally {
            http.close();
        }
    });

    it("leaves / to Alchemy's Cloudflare plugin under alchemy dev", async () => {
        vi.stubEnv("ALCHEMY_CLOUDFLARE_VITE_INJECTED", "1");
        const injected = await devServer();
        const http = await listen(injected.middlewares);

        try {
            // Nothing in this Vite answers it: the injected plugin's Worker proxy would.
            expect((await devRequest(http, "/")).status).toBe(404);
        } finally {
            http.close();
            await injected.close();
            vi.unstubAllEnvs();
        }
    });
});
