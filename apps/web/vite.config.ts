import {
    plugin as htmlServer,
    type Plugin as HtmlServerPlugin,
} from "effect/ui/html/HtmlServerVite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSET_MANIFEST } from "@artisann-port/assets/manifest";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { fillDocumentHead, type DocumentHeadSettings } from "./src/document-head.ts";

/** The Worker wraps the server entry, so it is the server build's input. */
const WORKER_INPUT = { index: "/src/worker.ts" };

// Canvas pixel reads require same-origin images. Keep the same immutable keys as R2.
const studioSprites = (): Plugin => {
    const images = new Map<string, string>();

    for (const { key, path } of Object.values(ASSET_MANIFEST)) {
        if (path.startsWith("sprites/")) {
            images.set(
                `/${key}`,
                fileURLToPath(new URL(`../../packages/assets/images/${path}`, import.meta.url)),
            );
        }
    }

    return {
        name: "portfolio:studio-sprites",
        configureServer(server) {
            server.middlewares.use((request, _response, next) => {
                const file = images.get(request.url ?? "");

                if (file !== undefined) request.url = `/@fs/${file}`;
                next();
            });
        },
        buildStart() {
            if (this.environment.name !== "client" || this.environment.mode !== "build") return;

            for (const [url, file] of images) {
                this.emitFile({
                    type: "asset",
                    fileName: url.slice(1),
                    source: readFileSync(file),
                });
            }
        },
    };
};

const documentHead = (settings: DocumentHeadSettings): Plugin => ({
    name: "portfolio:document-head",
    transformIndexHtml: { order: "post", handler: (html) => fillDocumentHead(html, settings) },
});

/** Runs after `HtmlServerVite`'s `config`, which names its own server module as the input. */
const workerInput = (): Plugin => ({
    name: "portfolio:worker-input",
    config: () => ({
        environments: { ssr: { build: { rolldownOptions: { input: WORKER_INPUT } } } },
    }),
});

/**
 * Under `alchemy dev`, Alchemy's Cloudflare plugin runs the Worker in workerd and answers pages
 * itself, so `HtmlServerVite` keeps its virtual modules but serves no pages.
 */
const pagesOutsideAlchemy = (plugin: HtmlServerPlugin): Plugin =>
    process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED === "1"
        ? {
              ...plugin,
              configureServer: (server) => {
                  plugin.configureServer(server);
              },
          }
        : plugin;

export default defineConfig(({ command, mode }) => {
    const env = loadEnv(mode, process.cwd(), "");
    const apiOrigin = env.PUBLIC_PORTFOLIO_API_URL || "https://presence.artisann.dev";

    return {
        plugins: [
            studioSprites(),
            documentHead({
                traksSiteKey: (env.TRAKS_SITE_KEY ?? "").trim(),
                assetsHost: env.PUBLIC_ASSETS_HOST ?? "",
            }),
            // The prerendered page is requested at the site's origin, its canonical URL.
            pagesOutsideAlchemy(
                htmlServer({
                    entry: "/src/entry.server.ts",
                    origin: "https://www.artisann.dev",
                    serverOutDir: "dist/server",
                }),
            ),
            workerInput(),
        ],
        envPrefix: ["VITE_", "PUBLIC_"],
        environments: {
            client: { build: { outDir: "dist/client" } },
            ssr: {
                // The Worker bundle carries its dependencies; dev loads them from node_modules.
                resolve: command === "build" ? { noExternal: true } : {},
                build: { rolldownOptions: { input: WORKER_INPUT } },
            },
        },
        server: {
            proxy: {
                "/api": { target: apiOrigin, changeOrigin: true, ws: true },
                "/presence": { target: apiOrigin, changeOrigin: true, ws: true },
                "/projects": { target: apiOrigin, changeOrigin: true },
            },
        },
    };
});
